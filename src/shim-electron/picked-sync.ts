// What a pick holds in memory, so that a call that answers at once can be made on a picked path: names, sizes and
// bytes read before the dialog's promise resolves, and writes taken into memory and carried out behind through the
// pick's handle, in order. `readPickedSync`, `statPickedSync`, `readdirPickedSync`, `writePickedSync` and the forms
// beside them are what a synchronous `fs` call is made of. The handle the table of picks holds is a wrapper over the
// pick's own, so an asynchronous call waits for the writes in flight and what it changes is seen here too. What it
// costs is picked-budget.ts's; README.md's Design notes, "picks", has the limits.

import { pickedName, registerPickedDirectory, registerPickedFile, resolvePickedPath, type PickedResolution } from './picked-paths.js'
import { addChange, appendOf, applyChanges, writeAt, writeWhole, type Change } from './picked-changes.js'
import { bareHandles, isMarker, knownSameness, onePlace, outermost, pathIn, sameFolder, sweepMarkers, type Spot } from './picked-places.js'
import { underOwnNames } from './picked-case.js'
import { account, patiently, patience, release, touch, type Patience } from './picked-budget.js'
import type { DirectoryHandle, FileHandle, FileStat } from '../contracts/handles.js'

export interface HoldLimits {
  /** The largest file whose bytes are kept. */
  readonly fileBytes: number
  /** The most bytes kept of one picked folder. */
  readonly folderBytes: number
  /** The most names listed of one picked folder. */
  readonly entries: number
  /** The most bytes kept of every pick together: past it the file used longest ago is let go. */
  readonly totalBytes: number
  /** How long reading one pick waits for the site's call budget. */
  readonly waitMs: number
}

export const HOLD_LIMITS: HoldLimits = { fileBytes: 64 * 1024 * 1024, folderBytes: 256 * 1024 * 1024, entries: 20_000, totalBytes: 256 * 1024 * 1024, waitMs: 20_000 }

/** Says that a write made behind a synchronous call failed. */
export type ReportWrite = (message: string, error: unknown) => void

const CHUNK = 1024 * 1024
const AT_ONCE = 16

interface FileNode {
  readonly kind: 'file'
  size: number
  mtimeMs: number
  /** Room for at least `size` bytes; `undefined` where they are not held. */
  data: Uint8Array | undefined
  pinned?: boolean
  /** How many changes were made to it here: a read in the background that one overtook is dropped. */
  changes?: number
}
interface FolderNode {
  readonly kind: 'folder'
  mtimeMs: number
  /** `undefined` where the folder was not listed. */
  entries: Map<string, Node> | undefined
  /** It holds more names than are listed ahead. */
  tooLarge?: boolean
}
/** A name the folder lists that leads nowhere. */
interface GoneNode { readonly kind: 'gone' }
/** A name that is there and has not been looked at yet. */
interface UnknownNode { readonly kind: 'unknown' }
type Node = FileNode | FolderNode | GoneNode | UnknownNode

interface Held {
  /** The stand-in folder: a picked folder itself, or the one that holds a picked file. */
  readonly root: FolderNode
  readonly limits: HoldLimits
  readonly report: ReportWrite
  /** Writes `bytes` as the whole content of `relative` through the pick's own handle. */
  readonly put: (relative: string, bytes: Uint8Array) => Promise<void>
  /** The last change asked for, finished or failed. */
  tail: Promise<unknown>
  /** The writes made behind that failed and nobody has been told of, by relative path. */
  readonly failed: Map<string, unknown>
  /** The changes of a descriptor waiting their turn, by the file they are to (`writeBehind`). */
  readonly queued: Map<FileNode, Change[]>
  /** Makes `changes` to `relative` through the pick's own handle. */
  readonly apply: (relative: string, changes: readonly Change[]) => Promise<void>
  /** How `relative` is looked at and read through the pick's own handle. */
  readonly source: Source
  /** The paths being read now because a call asked for them. */
  readonly loading: Set<string>
}

interface Source {
  readonly stat: (relative: string) => Promise<FileStat>
  readonly list: (relative: string) => Promise<readonly string[]>
  readonly read: (relative: string) => Promise<Uint8Array>
}

/** By the wrapping handle, which is what the table of picks holds. */
const picks = new WeakMap<object, Held>()

// ---- The tree

const fileNode = (stat: Pick<FileStat, 'size' | 'mtimeMs'>, data?: Uint8Array): FileNode => ({ kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs, data })

const partsOf = (relative: string): string[] => relative.split('/').filter((part) => part !== '' && part !== '.')

function nodeAt (held: Held, relative: string): Node | 'missing' | 'unlisted' {
  let at: Node = held.root
  for (const part of partsOf(relative)) {
    if (at.kind === 'unknown') return 'unlisted'
    if (at.kind !== 'folder') return 'missing'
    if (at.entries === undefined) return 'unlisted'
    const next: Node | undefined = at.entries.get(part)
    if (next === undefined) return 'missing'
    at = next
  }
  return at
}

/** The listed folder `relative` is in, and its name there; `undefined` where that is not known. */
function placeOf (held: Held, relative: string): { entries: Map<string, Node>, name: string } | undefined {
  const parts = partsOf(relative)
  const name = parts.pop()
  if (name === undefined) return undefined
  const folder = nodeAt(held, parts.join('/'))
  if (typeof folder === 'string' || folder.kind !== 'folder' || folder.entries === undefined) return undefined
  return { entries: folder.entries, name }
}

const changed = (node: FileNode): void => { node.changes = (node.changes ?? 0) + 1 }

/** Puts `bytes` at `position` of a held file, growing it; a file that would grow past what is kept is let go of. */
function patch (held: Held, node: FileNode, position: number, bytes: Uint8Array): void {
  const size = Math.max(node.size, position + bytes.length)
  changed(node)
  if (node.data !== undefined && size <= held.limits.fileBytes) {
    if (size > node.data.length) {
      const room = new Uint8Array(Math.min(Math.max(size, node.data.length * 2), held.limits.fileBytes))
      room.set(node.data.subarray(0, node.size))
      node.data = room
    } else if (position > node.size) {
      node.data.fill(0, node.size, position)
    }
    node.data.set(bytes, position)
  } else {
    node.data = undefined
  }
  node.size = size
  node.mtimeMs = Date.now()
  account(node, held.limits.totalBytes)
}

function resize (held: Held, node: FileNode, length: number): void {
  if (length > node.size) { patch(held, node, node.size, new Uint8Array(length - node.size)); return }
  changed(node)
  node.size = length
  node.mtimeMs = Date.now()
}

/** The file at `relative`, made empty where its folder is listed and has none of that name. */
function fileAt (held: Held, relative: string): FileNode | undefined {
  const place = placeOf(held, relative)
  if (place === undefined) return undefined
  let node = place.entries.get(place.name)
  if (node === undefined) {
    node = fileNode({ size: 0, mtimeMs: Date.now() }, new Uint8Array(0))
    place.entries.set(place.name, node)
  }
  return node.kind === 'file' ? node : undefined
}

/** The whole content of `relative` becomes `bytes`, which is copied. */
function replace (held: Held, relative: string, bytes: Uint8Array): void {
  const node = fileAt(held, relative)
  if (node === undefined) return
  changed(node)
  node.data = bytes.length <= held.limits.fileBytes ? bytes.slice() : undefined
  node.size = bytes.length
  node.mtimeMs = Date.now()
  account(node, held.limits.totalBytes)
}

/** A change that did not happen leaves what is held of the file unknown. */
function forget (held: Held, relative: string): void {
  const node = nodeAt(held, relative)
  if (typeof node === 'string' || node.kind !== 'file') return
  changed(node)
  release(node)
}

// ---- The order of changes

/** Runs `change` after every change asked for before it. */
async function inOrder<T> (held: Held, change: () => Promise<T>): Promise<T> {
  const next = held.tail.then(change, change)
  held.tail = next.catch(() => {})
  return await next
}

/** Runs `read` once the changes asked for before it are made. */
async function afterWrites<T> (held: Held, read: () => Promise<T>): Promise<T> {
  await held.tail
  return await read()
}

/** Rejects once with the failure of a write made behind on `relative`, if there was one. */
function tellFailure (held: Held, relative: string): void {
  if (!held.failed.has(relative)) return
  const error = held.failed.get(relative)
  held.failed.delete(relative)
  throw error
}

async function changing<T> (held: Held, relative: string, change: () => Promise<T>): Promise<T> {
  // What a descriptor changes after this must be carried out after it.
  const node = nodeAt(held, relative)
  if (typeof node !== 'string' && node.kind === 'file') held.queued.delete(node)
  return await inOrder(held, async () => {
    tellFailure(held, relative)
    try {
      return await change()
    } catch (error) {
      forget(held, relative)
      throw error
    }
  })
}

// ---- The wrapping handles

/** `handle`, whose file is at `relative` of the pick: the same calls, in order with the writes, and seen by the tree. */
function heldFile (held: Held, handle: FileHandle, relative: string): FileHandle {
  const node = (): FileNode | undefined => {
    const at = nodeAt(held, relative)
    return typeof at !== 'string' && at.kind === 'file' ? at : undefined
  }
  return {
    get id () { return handle.id },
    ...(handle.name === undefined ? {} : { name: handle.name }),
    get closed () { return handle.closed },
    close: async () => { await afterWrites(held, async () => { await handle.close() }) },
    read: async (opts) => await afterWrites(held, async () => await handle.read(opts)),
    write: async (opts) => {
      const at = node()
      if (at !== undefined) patch(held, at, opts.position, opts.data)
      const wrote = await changing(held, relative, async () => await handle.write(opts))
      // What the file did not take must not stay held as though it had.
      if (wrote < opts.data.length) forget(held, relative)
      return wrote
    },
    readable: (opts) => handle.readable(opts),
    writable: (opts) => {
      // What a stream writes does not pass through here.
      forget(held, relative)
      return handle.writable(opts)
    },
    stat: async () => await afterWrites(held, async () => await handle.stat()),
    truncate: async (length) => {
      const at = node()
      if (at !== undefined) resize(held, at, length)
      await changing(held, relative, async () => { await handle.truncate(length) })
    },
    sync: async () => { await changing(held, relative, async () => { await handle.sync() }) }
  }
}

function heldFolder (held: Held, handle: DirectoryHandle): DirectoryHandle {
  /** Takes `path` out of the tree at once, and puts it back if the call fails. */
  const without = (path: string): (() => void) => {
    const place = placeOf(held, path)
    const node = place?.entries.get(place.name)
    if (place === undefined || node === undefined) return () => {}
    place.entries.delete(place.name)
    return () => { if (!place.entries.has(place.name)) place.entries.set(place.name, node) }
  }
  const undoing = async (undo: () => void, change: () => Promise<void>): Promise<void> => {
    await inOrder(held, async () => {
      try { await change() } catch (error) { undo(); throw error }
    })
  }
  return {
    get id () { return handle.id },
    get closed () { return handle.closed },
    close: async () => { await afterWrites(held, async () => { await handle.close() }) },
    readdir: (async (path?: string) => await afterWrites(held, async () => (await handle.readdir(path)).filter((name) => !isMarker(name)))) as unknown as DirectoryHandle['readdir'],
    stat: async (path) => await afterWrites(held, async () => await handle.stat(path)),
    readFile: async (path) => await afterWrites(held, async () => await handle.readFile(path)),
    writeFile: async (path, data) => {
      replace(held, path, data)
      await changing(held, path, async () => { await handle.writeFile(path, data) })
    },
    mkdir: async (path, opts) => {
      const made: Array<() => void> = []
      let folder: FolderNode = held.root
      for (const part of partsOf(path)) {
        const entries: Map<string, Node> | undefined = folder.entries
        if (entries === undefined) break
        let next: Node | undefined = entries.get(part)
        if (next === undefined) {
          next = { kind: 'folder', mtimeMs: Date.now(), entries: new Map() }
          entries.set(part, next)
          made.push(() => { entries.delete(part) })
        }
        if (next.kind !== 'folder') break
        folder = next
      }
      await undoing(() => { for (const undo of made.reverse()) undo() }, async () => { await handle.mkdir(path, opts) })
    },
    rm: async (path, opts) => { await undoing(without(path), async () => { await handle.rm(path, opts) }) },
    rmdir: async (path) => {
      const undo = without(path)
      await undoing(() => { undo(); unlist(held, path) }, async () => { await removeEmpty(handle, path) })
    },
    rename: async (from, to) => {
      const source = placeOf(held, from)
      const node = source?.entries.get(source.name)
      const restoreTo = without(to)
      const restoreFrom = without(from)
      const target = placeOf(held, to)
      if (target !== undefined && node !== undefined) target.entries.set(target.name, node)
      await undoing(() => {
        if (target !== undefined && node !== undefined) target.entries.delete(target.name)
        restoreFrom()
        restoreTo()
      }, async () => {
        // A file whose write failed is not whole: moved over another, it would take the place of the good one.
        tellFailure(held, from)
        await handle.rename(from, to)
      })
    },
    open: async (path, flags) => {
      const file = await afterWrites(held, async () => await handle.open(path, flags))
      if (/[wa+]/.test(flags)) {
        const node = fileAt(held, path)
        if (node !== undefined && flags.startsWith('w')) resize(held, node, 0)
      }
      return heldFile(held, file, path)
    }
  } satisfies Omit<DirectoryHandle, 'watch'> as DirectoryHandle
}

/** A folder whose removal was refused holds what is not held here: it is listed again when asked. */
function unlist (held: Held, relative: string): void {
  const node = nodeAt(held, relative)
  if (typeof node !== 'string' && node.kind === 'folder' && node.entries?.size === 0) node.entries = undefined
}

/**
 * Removes a folder only while it is empty, in one step where the pick has `rmdir`. Where it has not, the folder is
 * listed just before it goes: what was held of it may be old.
 */
async function removeEmpty (handle: DirectoryHandle, path: string): Promise<void> {
  // A marker left behind would hold the folder.
  await sweepMarkers()
  const { rmdir } = handle as { rmdir?: (path: string) => Promise<void> }
  if (typeof rmdir === 'function') {
    try {
      await rmdir.call(handle, path)
      return
    } catch (error) {
      // A Worker's handle answers every name, and says here that the page's pick has none of this one.
      if (!/^the pick has no method/.test(String((error as { message?: unknown }).message))) throw error
    }
  }
  if ((await handle.readdir(path)).length > 0) throw pickError('ENOTEMPTY', 'rmdir', path)
  await handle.rm(path, { recursive: true })
}

// ---- Holding a pick
//
// What is read ahead is what a synchronous call may ask for first (`ahead`): names, stats and contents, up to the
// limits, for a program that names a call that reads; every name and stat and no contents (`'names'`) for one that only
// looks; else the names of a picked folder's own level. A picked file is always looked at. Anything not read is read when
// a call asks for it, which answers `EAGAIN` until it is there.

/** `true`: contents too. `'names'`: the whole tree's names and stats. `false`: a folder's own level. */
export type Ahead = boolean | 'names'

async function readWhole (handle: FileHandle, size: number, waiting: Patience): Promise<Uint8Array> {
  const out = new Uint8Array(size)
  let at = 0
  while (at < size) {
    const bytes = await patiently(waiting, async () => await handle.read({ position: at, length: Math.min(CHUNK, size - at) }))
    if (bytes.length === 0) return out.subarray(0, at)
    out.set(bytes, at)
    at += bytes.length
  }
  return out
}

async function eachAtOnce<T> (items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
    while (next < items.length) await run(items[next++] as T)
  }))
}

/** What a failed look says of a name: gone only where the pick says there is nothing. */
const failedLook = (error: unknown): Node => {
  const { code, platformCode } = error as { code?: string, platformCode?: string }
  return code === 'notFound' || platformCode === 'ENOENT' ? { kind: 'gone' } : { kind: 'unknown' }
}

/** The names of a folder, each not looked at yet; a folder with more than `room` of them stays unlisted. */
async function listNames (node: FolderNode, list: () => Promise<readonly string[]>, room: number, waiting: Patience): Promise<readonly string[]> {
  const names = (await patiently(waiting, list)).filter((name) => !isMarker(name))
  if (names.length > room) { node.tooLarge = true; return [] }
  node.entries = new Map(names.map((name) => [name, { kind: 'unknown' }]))
  return names
}

const folderNode = (mtimeMs: number): FolderNode => ({ kind: 'folder', mtimeMs, entries: undefined })

/** Lists the folder breadth first, then, with `contents`, reads the files that fit, in the order they were found. */
async function listFolder (handle: DirectoryHandle, root: FolderNode, limits: HoldLimits, waiting: Patience, contents: boolean): Promise<void> {
  const folders: Array<{ node: FolderNode, path: string }> = [{ node: root, path: '' }]
  const files: Array<{ node: FileNode, path: string }> = []
  let room = limits.entries
  for (let index = 0; index < folders.length; index++) {
    const { node, path } = folders[index] as { node: FolderNode, path: string }
    try {
      const names = await listNames(node, async () => await handle.readdir(path === '' ? undefined : path), room, waiting)
      room -= names.length
      await eachAtOnce(names, async (name) => {
        const at = path === '' ? name : `${path}/${name}`
        try {
          const stat = await patiently(waiting, async () => await handle.stat(at))
          if (stat.isDirectory) {
            const folder = folderNode(stat.mtimeMs)
            node.entries?.set(name, folder)
            folders.push({ node: folder, path: at })
          } else {
            const file = fileNode(stat)
            node.entries?.set(name, file)
            files.push({ node: file, path: at })
          }
        } catch (error) { node.entries?.set(name, failedLook(error)) }
      })
    } catch { /* stays unlisted, and is listed when asked */ }
  }
  if (!contents) return
  let bytes = Math.min(limits.folderBytes, limits.totalBytes)
  const fitting = files.filter(({ node }) => {
    if (node.size > limits.fileBytes || node.size > bytes) return false
    bytes -= node.size
    return true
  })
  await eachAtOnce(fitting, async ({ node, path }) => {
    try {
      const data = await patiently(waiting, async () => await handle.readFile(path))
      if (data.length > limits.fileBytes) return
      node.data = data
      node.size = data.length
      account(node, limits.totalBytes)
    } catch { /* read when asked */ }
  })
}

/** Looks at each step of `relative` not looked at yet, and reads the file or lists the folder it names. */
async function fetch (held: Held, relative: string): Promise<void> {
  const waiting = patience(held.limits.waitMs)
  const parts = partsOf(relative)
  let node: Node = held.root
  for (let depth = 0; depth <= parts.length; depth++) {
    const path = parts.slice(0, depth).join('/')
    if (node.kind === 'folder' && node.entries === undefined && node.tooLarge !== true) {
      await listNames(node, async () => await held.source.list(path), held.limits.entries, waiting)
    }
    if (depth === parts.length || node.kind !== 'folder') break
    const name = parts[depth] as string
    let next: Node | undefined = node.entries?.get(name)
    if (next === undefined) return
    if (next.kind === 'unknown') {
      const at = parts.slice(0, depth + 1).join('/')
      try {
        const stat = await patiently(waiting, async () => await held.source.stat(at))
        next = stat.isDirectory ? folderNode(stat.mtimeMs) : fileNode(stat)
      } catch (error) { next = failedLook(error) }
      node.entries?.set(name, next)
    }
    node = next
  }
  if (node.kind !== 'file' || node.data !== undefined || node.size > held.limits.fileBytes) return
  const seen = node.changes
  // In turn with the writes, so one asked for before this read is on the disk when it is made.
  const data = await patiently(waiting, async () => await inOrder(held, async () => await held.source.read(relative)))
  // A change made while it was read is newer than what was read.
  if (node.data !== undefined || node.changes !== seen || data.length > held.limits.fileBytes) return
  node.data = data
  node.size = data.length
  account(node, held.limits.totalBytes)
}

function fetchLater (held: Held, relative: string): void {
  if (held.loading.has(relative)) return
  held.loading.add(relative)
  void afterWrites(held, async () => { await fetch(held, relative) })
    .catch(() => {})
    .finally(() => { held.loading.delete(relative) })
}

/** Registers a picked file whose node is `node`: the stand-in path ends in its name, made safe. */
function registerHeldFile (handle: FileHandle, name: string, node: Node, report: ReportWrite, limits: HoldLimits): string {
  const kept = pickedName(name)
  const held: Held = {
    root: { kind: 'folder', mtimeMs: Date.now(), entries: new Map([[kept, node]]) },
    limits,
    report,
    put: async (_relative, bytes) => {
      await handle.truncate(0)
      await writeWhole(handle, 0, bytes)
      await handle.sync()
    },
    tail: Promise.resolve(),
    failed: new Map(),
    queued: new Map(),
    apply: async (_relative, changes) => { await applyChanges(handle, changes) },
    source: {
      stat: async () => await handle.stat(),
      list: async () => [kept],
      read: async () => await readWhole(handle, (await handle.stat()).size, patience(limits.waitMs))
    },
    loading: new Set()
  }
  const wrapped = heldFile(held, handle, kept)
  picks.set(wrapped, held)
  return registerPickedFile(wrapped, kept)
}

/** Reads what fits of a picked file and answers its stand-in path. A file that cannot be read is picked all the same. */
export async function holdPickedFile (handle: FileHandle, name: string, report: ReportWrite, limits: HoldLimits = HOLD_LIMITS, ahead: Ahead = true): Promise<string> {
  const waiting = patience(limits.waitMs)
  let node: Node
  try {
    node = fileNode(await patiently(waiting, async () => await handle.stat()))
  } catch (error) { node = failedLook(error) }
  if (ahead === true && node.kind === 'file' && node.size <= Math.min(limits.fileBytes, limits.totalBytes)) {
    try {
      node.data = await readWhole(handle, node.size, waiting)
      account(node, limits.totalBytes)
    } catch { /* read when asked */ }
  }
  return registerHeldFile(handle, name, node, report, limits)
}

/** A file that starts empty, held at once: what a save dialog that answers at once makes. */
export function holdEmptyFile (handle: FileHandle, name: string, report: ReportWrite, limits: HoldLimits = HOLD_LIMITS): string {
  const node = fileNode({ size: 0, mtimeMs: Date.now() }, new Uint8Array(0))
  return registerHeldFile(handle, name, node, report, limits)
}

/** Lists a picked folder, reads what fits and answers its stand-in path. */
export async function holdPickedDirectory (bare: DirectoryHandle, report: ReportWrite, limits: HoldLimits = HOLD_LIMITS, ahead: Ahead = true): Promise<string> {
  const handle = underOwnNames(bare)
  const root = folderNode(Date.now())
  const waiting = patience(limits.waitMs)
  if (ahead !== false) await listFolder(handle, root, limits, waiting, ahead === true)
  else await listNames(root, async () => await handle.readdir(), limits.entries, waiting).catch(() => {})
  const held: Held = {
    root,
    limits,
    report,
    put: async (relative, bytes) => { await handle.writeFile(relative, bytes) },
    tail: Promise.resolve(),
    failed: new Map(),
    queued: new Map(),
    apply: async (relative, changes) => {
      // An append alone makes the file again if another program took it away, as Node's does.
      const file = await handle.open(relative, changes.every((change) => change.kind === 'append') ? 'a' : 'r+')
      try { await applyChanges(file, changes) } finally { await file.close() }
    },
    source: {
      stat: async (relative) => await handle.stat(relative),
      list: async (relative) => await handle.readdir(relative === '' ? undefined : relative),
      read: async (relative) => await handle.readFile(relative)
    },
    loading: new Set()
  }
  const wrapped = heldFolder(held, handle)
  picks.set(wrapped, held)
  bareHandles.set(wrapped, bare)
  return registerPickedDirectory(wrapped)
}

/** Lets go of the bytes held for the pick behind `path`: a call that asks for them again reads them again. */
export function releasePicked (path: string): void {
  const resolved = resolvePickedPath(path)
  if (resolved?.status !== 'pick') return
  const held = picks.get(resolved.entry.handle)
  if (held === undefined) return
  const walk = (node: Node): void => {
    if (node.kind === 'file' && node.pinned !== true) release(node)
    else if (node.kind === 'folder') for (const child of node.entries?.values() ?? []) walk(child)
  }
  walk(held.root)
}

// ---- The synchronous calls

const ERRNO = { ENOENT: -2, EBADF: -9, EACCES: -13, EEXIST: -17, ENOTDIR: -20, EISDIR: -21, ENOTEMPTY: -39, ENOSYS: -38, EAGAIN: -11 } as const
const DESCRIPTION = {
  ENOENT: 'no such file or directory',
  EBADF: 'bad file descriptor',
  EEXIST: 'file already exists',
  ENOTEMPTY: 'directory not empty',
  EACCES: 'permission denied',
  ENOTDIR: 'not a directory',
  EISDIR: 'illegal operation on a directory',
  ENOSYS: 'function not implemented',
  EAGAIN: 'resource temporarily unavailable'
} as const

/** An error in the shape of Node's, which `why` explains where the plain sentence would not. */
function pickError (code: keyof typeof ERRNO, syscall: string, path: string, why?: string): Error {
  const message = `${code}: ${DESCRIPTION[code]}${why === undefined ? '' : ` (${why})`}, ${syscall} '${path}'`
  return Object.assign(new Error(message), { code, errno: ERRNO[code], syscall, path })
}

interface Target { readonly held: Held, readonly relative: string, readonly picked: Extract<PickedResolution, { status: 'pick' }> }

/** The pick `path` is in, or `undefined` for a path that is no picked one. */
function targetOf (path: string, syscall: string, instead: string): Target | undefined {
  const picked = resolvePickedPath(path)
  if (picked === undefined) return undefined
  if (picked.status === 'list') throw pickError('EACCES', syscall, path, 'picked paths cannot be listed: use the path the dialog returned')
  if (picked.status === 'stale') {
    throw pickError('ENOENT', syscall, path, 'the pick behind this path did not survive a reload, or was revoked: ask the person to pick it again')
  }
  const held = picks.get(picked.entry.handle)
  if (held === undefined) throw pickError('ENOSYS', syscall, path, `nothing of this pick is held: use ${instead}`)
  return { held, relative: picked.relative, picked }
}

/** `EAGAIN` for what is there and not read: it is read now, so a later task finds it. */
function later (target: Target, path: string, syscall: string, instead: string, there: boolean): Error {
  fetchLater(target.held, target.relative)
  const why = `this is not held in memory and is being read now: try again in a later task, or use ${instead}`
  return Object.assign(pickError('EAGAIN', syscall, path, why), { there })
}

function known (target: Target, path: string, syscall: string, instead: string): FileNode | FolderNode {
  const node = nodeAt(target.held, target.relative)
  if (node === 'unlisted') {
    if (tooLargeAbove(target.held, target.relative)) throw pickError('ENOSYS', syscall, path, `this folder was too large to list ahead: use ${instead}`)
    throw later(target, path, syscall, instead, false)
  }
  if (node === 'missing' || node.kind === 'gone') throw pickError('ENOENT', syscall, path)
  if (node.kind === 'unknown') throw later(target, path, syscall, instead, true)
  return node
}

function tooLargeAbove (held: Held, relative: string): boolean {
  let at: Node | undefined = held.root
  for (const part of partsOf(relative)) {
    if (at?.kind !== 'folder') return false
    if (at.tooLarge === true) return true
    at = at.entries?.get(part)
  }
  return at?.kind === 'folder' && at.tooLarge === true
}

/** The file's node with its bytes, or why they are not to be had. */
function bytesOf (target: Target, path: string, syscall: string, instead: string): FileNode & { data: Uint8Array } {
  const node = known(target, path, syscall, instead)
  if (node.kind === 'folder') throw pickError('EISDIR', 'read', path)
  if (node.data === undefined) {
    const { fileBytes, totalBytes } = target.held.limits
    if (node.size > Math.min(fileBytes, totalBytes)) throw pickError('ENOSYS', syscall, path, `this file is too large to hold in memory: use ${instead}`)
    throw later(target, path, syscall, instead, true)
  }
  touch(node)
  return node as FileNode & { data: Uint8Array }
}

/** The bytes of a picked file, a copy; `undefined` for a path that is no picked one. */
export function readPickedSync (path: string): Uint8Array | undefined {
  const instead = 'fs.promises.readFile'
  const target = targetOf(path, 'open', instead)
  if (target === undefined) return undefined
  const node = bytesOf(target, path, 'open', instead)
  return node.data.slice(0, node.size)
}

export function statPickedSync (path: string): FileStat | undefined {
  const instead = 'fs.promises.stat'
  const target = targetOf(path, 'stat', instead)
  if (target === undefined) return undefined
  const node = known(target, path, 'stat', instead)
  return node.kind === 'file'
    ? { size: node.size, isFile: true, isDirectory: false, mtimeMs: node.mtimeMs }
    : { size: 0, isFile: false, isDirectory: true, mtimeMs: node.mtimeMs }
}

export function readdirPickedSync (path: string): string[] | undefined {
  const instead = 'fs.promises.readdir'
  const target = targetOf(path, 'scandir', instead)
  if (target === undefined) return undefined
  const node = known(target, path, 'scandir', instead)
  if (node.kind === 'file') throw pickError('ENOTDIR', 'scandir', path)
  if (node.entries === undefined) {
    if (node.tooLarge === true) throw pickError('ENOSYS', 'scandir', path, `this folder was too large to list ahead: use ${instead}`)
    throw later(target, path, 'scandir', instead, true)
  }
  return [...node.entries.keys()].sort()
}

/** Makes a write in its turn. One that fails is known as failed before the change after it runs, and is reported. */
function behind (held: Held, relative: string, path: string, write: () => Promise<void>, letGo: () => void): void {
  void inOrder(held, async () => {
    try {
      await write()
    } catch (error) {
      held.failed.set(relative, error)
      letGo()
      held.report(`a write to the picked file ${path} failed`, error)
    }
  })
}

/**
 * Makes `bytes` the whole content of a picked file, or of a file in a picked folder, and answers `true`; `false` for
 * a path that is no picked one. Memory has it at once and the pick's handle after the writes before it. A write that
 * fails is reported, and thrown by the next write of the same file.
 */
export function writePickedSync (path: string, bytes: Uint8Array): boolean {
  const target = targetOf(path, 'open', 'fs.promises.writeFile')
  if (target === undefined) return false
  const { held, relative, picked } = target
  const node = nodeAt(held, relative)
  if (node === 'unlisted') throw pickError('ENOSYS', 'open', path, 'this folder was too large to list ahead: use fs.promises.writeFile')
  if (typeof node !== 'string' && node.kind === 'folder') throw pickError('EISDIR', 'open', path)
  if (picked.entry.kind === 'file' && relative !== picked.entry.name) throw pickError('EACCES', 'open', path, "a picked file's folder holds only that file")
  if (placeOf(held, relative) === undefined) throw pickError('ENOENT', 'open', path)
  tellFailure(held, relative)
  const copy = bytes.slice()
  replace(held, relative, copy)
  // A change made after this one must be written after it.
  const over = nodeAt(held, relative)
  if (typeof over !== 'string' && over.kind === 'file') held.queued.delete(over)
  behind(held, relative, path, async () => { await held.put(relative, copy) }, () => { forget(held, relative) })
  return true
}

/**
 * Carries `change` to the file `node`, after the changes asked for before it: those made before its turn come share
 * the one. They are bound to the file and to the name it has now, so a rename asked for later finds it written.
 */
function writeBehind (held: Held, relative: string, path: string, node: FileNode, change: Change): void {
  const waiting = held.queued.get(node)
  if (waiting !== undefined) { addChange(waiting, change); return }
  const changes = [change]
  held.queued.set(node, changes)
  node.pinned = true
  behind(held, relative, path, async () => {
    if (held.queued.get(node) === changes) held.queued.delete(node)
    node.pinned = false
    await held.apply(relative, changes)
  }, () => { release(node) })
}

/** A file held open: the synchronous twin's handle (orivon.fs's), over memory. */
export interface PickedOpenFile {
  read (opts: { position: number, length: number }): Uint8Array
  write (opts: { position: number, data: Uint8Array }): number
  stat (): FileStat
  truncate (length: number): void
  sync (): void
  close (): void
}

/**
 * A descriptor of a picked file, over what is held of it: `flags` is one of the strings `orivon.fs.open` takes.
 * `undefined` for a path that is no picked one.
 */
export function openPickedSync (path: string, flags: string): PickedOpenFile | undefined {
  const instead = 'fs.promises.open'
  const target = targetOf(path, 'open', instead)
  if (target === undefined) return undefined
  const { held, relative } = target
  const found = nodeAt(held, relative)
  if (found === 'unlisted') throw pickError('ENOSYS', 'open', path, `this folder was too large to list ahead: use ${instead}`)
  if (typeof found !== 'string' && found.kind === 'unknown') throw later(target, path, 'open', instead, true)
  const exists = typeof found !== 'string' && found.kind !== 'gone'
  const writes = /[wa+]/.test(flags)
  if (exists && flags.includes('x')) throw pickError('EEXIST', 'open', path)
  if (exists && found.kind === 'folder' && writes) throw pickError('EISDIR', 'open', path)
  if (!exists && flags.startsWith('r')) throw pickError('ENOENT', 'open', path)
  if (!exists || flags.startsWith('w')) writePickedSync(path, new Uint8Array(0))
  const appends = flags.startsWith('a')

  const file = (syscall: string): FileNode & { data: Uint8Array } => bytesOf(target, path, syscall, instead)
  /** The file to change, `size` bytes long at least once changed. */
  const changed = (syscall: string, size: number): FileNode => {
    if (!writes) throw pickError('EBADF', syscall, path)
    const node = file(syscall)
    if (size > held.limits.fileBytes) throw pickError('ENOSYS', syscall, path, `a file this large is not held: use ${instead}`)
    tellFailure(held, relative)
    return node
  }
  // A file that was not read ahead fails at the open, not at the first read.
  if (known(target, path, 'open', instead).kind === 'file') file('open')
  return {
    read: ({ position, length }) => {
      const node = file('read')
      return node.data.slice(Math.min(position, node.size), Math.min(position + length, node.size))
    },
    write: ({ position, data }) => {
      // An append goes to the end, wherever it was told to go, as Node's does on Linux.
      const at = appends ? file('write').size : position
      const node = changed('write', at + data.length)
      patch(held, node, at, data)
      writeBehind(held, relative, path, node, appends ? appendOf(data) : writeAt(at, data))
      return data.length
    },
    stat: () => statPickedSync(path) as FileStat,
    truncate: (length) => {
      const node = changed('ftruncate', length)
      resize(held, node, length)
      writeBehind(held, relative, path, node, { kind: 'truncate', length })
    },
    sync: () => { tellFailure(held, relative) },
    close: () => {}
  }
}

/** Checks a change of a picked folder's names against what is held, then has the pick make it behind. */
function changeNames (target: Target, path: string, change: (handle: DirectoryHandle) => Promise<void>): void {
  const { entry } = target.picked
  if (entry.kind !== 'directory') throw pickError('EACCES', 'open', path, "a picked file's folder holds only that file")
  // The handle of the table is the wrapper, which changes the names held before it first waits.
  void change(entry.handle).catch((error: unknown) => { target.held.report(`a change to the picked path ${path} failed`, error) })
}

export function mkdirPickedSync (path: string, recursive: boolean): boolean {
  const target = targetOf(path, 'mkdir', 'fs.promises.mkdir')
  if (target === undefined) return false
  const node = nodeAt(target.held, target.relative)
  if (node === 'unlisted') throw pickError('ENOSYS', 'mkdir', path, 'this folder was too large to list ahead: use fs.promises.mkdir')
  if (node !== 'missing') {
    if (recursive && node.kind === 'folder') return true
    throw pickError('EEXIST', 'mkdir', path)
  }
  if (!recursive && placeOf(target.held, target.relative) === undefined) throw pickError('ENOENT', 'mkdir', path)
  changeNames(target, path, async (handle) => { await handle.mkdir(target.relative, { recursive }) })
  return true
}

export function rmPickedSync (path: string, recursive: boolean): boolean {
  const target = targetOf(path, 'rm', 'fs.promises.rm')
  if (target === undefined) return false
  const node = known(target, path, 'rm', 'fs.promises.rm')
  if (target.relative === '') throw pickError('EACCES', 'rm', path, 'a picked folder itself cannot be removed')
  if (!recursive && node.kind === 'folder' && (node.entries === undefined || node.entries.size > 0)) throw pickError('ENOTEMPTY', 'rm', path)
  changeNames(target, path, async (handle) => { await handle.rm(target.relative, { recursive }) })
  return true
}

/** Removes an empty picked folder: the pick itself decides it is still empty when its turn comes. */
export function rmdirPickedSync (path: string): boolean {
  const target = targetOf(path, 'rmdir', 'fs.promises.rmdir')
  if (target === undefined) return false
  const node = known(target, path, 'rmdir', 'fs.promises.rmdir')
  if (target.relative === '') throw pickError('EACCES', 'rmdir', path, 'a picked folder itself cannot be removed')
  if (node.kind !== 'folder') throw pickError('ENOTDIR', 'rmdir', path)
  if (node.entries === undefined || node.entries.size > 0) throw pickError('ENOTEMPTY', 'rmdir', path)
  changeNames(target, path, async (handle) => { await handle.rmdir(target.relative) })
  return true
}

// ---- Two picks of one place (picked-places.ts)

const folderSpot = (target: Target, dir: string): Spot | undefined =>
  target.picked.entry.kind === 'directory' ? { id: target.picked.entry.id, folder: target.picked.entry.handle, dir } : undefined

const parentOf = (relative: string): string => relative.split('/').slice(0, -1).join('/')

const nameOf = (relative: string): string => relative.split('/').pop() as string

/**
 * A synchronous call cannot find out whether two picks are one place. Where `from` and `to` look like one file (a
 * name and a size that agree) and nothing is known, it is found out behind and the call is `EAGAIN`.
 */
export function settlePlacesSync (from: string, to: string, syscall: string, instead: string): void {
  const source = targetOf(from, syscall, instead)
  const target = targetOf(to, syscall, instead)
  if (source === undefined || target === undefined || source.held === target.held) return
  if (nameOf(source.relative) !== nameOf(target.relative)) return
  const a = folderSpot(source, parentOf(source.relative))
  const b = folderSpot(target, parentOf(target.relative))
  if (a === undefined || b === undefined || knownSameness(a, b) !== undefined) return
  const one = nodeAt(source.held, source.relative)
  const two = nodeAt(target.held, target.relative)
  if (typeof one === 'string' || typeof two === 'string' || one.kind !== 'file' || two.kind !== 'file' || one.size !== two.size) return
  void sameFolder(a, b).catch(() => {})
  const why = `whether these two picked folders are one place is being found out: try again in a later task, or use ${instead}`
  throw Object.assign(pickError('EAGAIN', syscall, from, why), { dest: to })
}

/**
 * A rename made through one pick is shown in the others the app named it by: called before the rename, it answers
 * what to call once it is made, with the id of the pick that made it.
 */
export function movedBetween (from: string, to: string): (through: string) => void {
  const [source, target] = [resolvePickedPath(from), resolvePickedPath(to)]
  if (source?.status !== 'pick' || target?.status !== 'pick') return () => {}
  const [a, b] = [picks.get(source.entry.handle), picks.get(target.entry.handle)]
  const node = a === undefined ? undefined : nodeAt(a, source.relative)
  const moved: Node = typeof node === 'object' && node.kind === 'file'
    ? fileNode(node, node.data?.slice(0, node.size))
    : { kind: 'unknown' }
  return (through) => {
    if (a !== undefined && source.entry.id !== through) placeOf(a, source.relative)?.entries.delete(nameOf(source.relative))
    if (b === undefined || target.entry.id === through) return
    const place = placeOf(b, target.relative)
    place?.entries.set(place.name, moved)
    if (place !== undefined && moved.kind === 'file' && moved.data !== undefined) account(moved, b.limits.totalBytes)
  }
}

/** The id of the pick `path` is in. */
export const pickId = (path: string): string => (resolvePickedPath(path) as Extract<PickedResolution, { status: 'pick' }>).entry.id

/** The two paths as one pick names both, where the two picks are one place; else `undefined`. */
export function throughOnePick (from: string, to: string): { from: string, to: string } | undefined {
  const [source, target] = [resolvePickedPath(from), resolvePickedPath(to)]
  if (source?.status !== 'pick' || target?.status !== 'pick' || source.entry.id === target.entry.id) return undefined
  if (source.entry.kind !== 'directory' || target.entry.kind !== 'directory') return undefined
  if (source.relative === '' || target.relative === '') return undefined
  const [a, b] = [onePlace(from), onePlace(to)]
  for (const id of [source.entry.id, target.entry.id, outermost(source.entry.id)]) {
    const [one, two] = [pathIn(id, a), pathIn(id, b)]
    if (one !== undefined && two !== undefined && resolvePickedPath(one)?.status === 'pick') return { from: one, to: two }
  }
  return undefined
}

/** Moves a name inside one picked folder; `false` where neither path is picked. */
export function renamePickedSync (from: string, to: string): boolean {
  const source = targetOf(from, 'rename', 'fs.promises.rename')
  const target = targetOf(to, 'rename', 'fs.promises.rename')
  if (source === undefined && target === undefined) return false
  if (source !== undefined && target !== undefined && source.held !== target.held) {
    const one = throughOnePick(from, to)
    if (one !== undefined) {
      // A file renamed onto itself stays as it is, as Linux has it.
      if (one.from === one.to) { known(source, from, 'rename', 'fs.promises.rename'); return true }
      const shown = movedBetween(from, to)
      renamePickedSync(one.from, one.to)
      shown(pickId(one.from))
      return true
    }
    settlePlacesSync(from, to, 'rename', 'fs.promises.rename')
  }
  if (source === undefined || target === undefined || source.held !== target.held) {
    throw Object.assign(new Error(`EXDEV: cross-device link not permitted, rename '${from}' -> '${to}'`), { code: 'EXDEV', errno: -18, syscall: 'rename', path: from, dest: to })
  }
  known(source, from, 'rename', 'fs.promises.rename')
  if (source.relative === '' || target.relative === '') throw pickError('EACCES', 'rename', from, 'a picked folder itself cannot be moved')
  if (placeOf(target.held, target.relative) === undefined) throw pickError('ENOENT', 'rename', to)
  changeNames(source, from, async (handle) => { await handle.rename(source.relative, target.relative) })
  return true
}
