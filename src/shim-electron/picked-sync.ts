// What a pick holds in memory, so that a call that answers at once can be made on a picked path: the names and sizes
// of everything picked and the bytes of each file that fits, read before the dialog's promise resolves, and writes
// taken into memory and carried out behind through the pick's handle, in order. `readPickedSync`, `statPickedSync`,
// `readdirPickedSync` and `writePickedSync` are what a synchronous `fs` call is made of. The handle the table of
// picks holds is a wrapper over the pick's own, so an asynchronous call waits for the writes in flight and what it
// changes is seen here too. README.md's Design notes, "picks", has the limits.

import { pickedName, registerPickedDirectory, registerPickedFile, resolvePickedPath, type PickedResolution } from './picked-paths.js'
import type { DirectoryHandle, FileHandle, FileStat } from '../contracts/handles.js'

export interface HoldLimits {
  /** The largest file whose bytes are kept. */
  readonly fileBytes: number
  /** The most bytes kept of one picked folder. */
  readonly folderBytes: number
  /** The most names listed of one picked folder. */
  readonly entries: number
}

export const HOLD_LIMITS: HoldLimits = { fileBytes: 64 * 1024 * 1024, folderBytes: 256 * 1024 * 1024, entries: 20_000 }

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
}
interface FolderNode {
  readonly kind: 'folder'
  mtimeMs: number
  /** `undefined` where the folder was not listed. */
  entries: Map<string, Node> | undefined
}
/** A name the folder lists and nothing could be read of. */
interface GoneNode { readonly kind: 'gone' }
type Node = FileNode | FolderNode | GoneNode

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
  /** The files with a write of what is held waiting its turn (`writeBehind`). */
  readonly queued: Set<string>
}

/** By the wrapping handle, which is what the table of picks holds. */
const picks = new WeakMap<object, Held>()

// ---- The tree

const fileNode = (stat: Pick<FileStat, 'size' | 'mtimeMs'>, data?: Uint8Array): FileNode => ({ kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs, data })

const partsOf = (relative: string): string[] => relative.split('/').filter((part) => part !== '' && part !== '.')

function nodeAt (held: Held, relative: string): Node | 'missing' | 'unlisted' {
  let at: Node = held.root
  for (const part of partsOf(relative)) {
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

/** Puts `bytes` at `position` of a held file, growing it; a file that would grow past what is kept is let go of. */
function patch (held: Held, node: FileNode, position: number, bytes: Uint8Array): void {
  const size = Math.max(node.size, position + bytes.length)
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
}

function resize (held: Held, node: FileNode, length: number): void {
  if (length > node.size) { patch(held, node, node.size, new Uint8Array(length - node.size)); return }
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
  node.data = bytes.length <= held.limits.fileBytes ? bytes.slice() : undefined
  node.size = bytes.length
  node.mtimeMs = Date.now()
}

/** A change that did not happen leaves what is held of the file unknown. */
function forget (held: Held, relative: string): void {
  const node = nodeAt(held, relative)
  if (typeof node !== 'string' && node.kind === 'file') node.data = undefined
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
      return await changing(held, relative, async () => await handle.write(opts))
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
    readdir: async (path) => await afterWrites(held, async () => await handle.readdir(path)),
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
      }, async () => { await handle.rename(from, to) })
    },
    open: async (path, flags) => {
      const file = await afterWrites(held, async () => await handle.open(path, flags))
      if (/[wa+]/.test(flags)) {
        const node = fileAt(held, path)
        if (node !== undefined && flags.startsWith('w')) resize(held, node, 0)
      }
      return heldFile(held, file, path)
    }
  }
}

// ---- Holding a pick

async function readWhole (handle: FileHandle, size: number): Promise<Uint8Array> {
  const out = new Uint8Array(size)
  let at = 0
  while (at < size) {
    const bytes = await handle.read({ position: at, length: Math.min(CHUNK, size - at) })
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

/** Lists the folder breadth first, then reads the files that fit, in the order they were found. */
async function listFolder (handle: DirectoryHandle, root: FolderNode, limits: HoldLimits): Promise<void> {
  const folders: Array<{ node: FolderNode, path: string }> = [{ node: root, path: '' }]
  const files: Array<{ node: FileNode, path: string }> = []
  let room = limits.entries
  for (let index = 0; index < folders.length; index++) {
    const { node, path } = folders[index] as { node: FolderNode, path: string }
    try {
      const names = await handle.readdir(path === '' ? undefined : path)
      if (names.length > room) continue
      room -= names.length
      const found = new Map<string, Node>(names.map((name) => [name, { kind: 'gone' }]))
      await eachAtOnce(names, async (name) => {
        const at = path === '' ? name : `${path}/${name}`
        try {
          const stat = await handle.stat(at)
          if (stat.isDirectory) {
            const folder: FolderNode = { kind: 'folder', mtimeMs: stat.mtimeMs, entries: undefined }
            found.set(name, folder)
            folders.push({ node: folder, path: at })
          } else {
            const file = fileNode(stat)
            found.set(name, file)
            files.push({ node: file, path: at })
          }
        } catch { /* a link to nothing, or a file the person may not read: named only */ }
      })
      node.entries = found
    } catch { /* stays unlisted */ }
  }
  let bytes = limits.folderBytes
  const fitting = files.filter(({ node }) => {
    if (node.size > limits.fileBytes || node.size > bytes) return false
    bytes -= node.size
    return true
  })
  await eachAtOnce(fitting, async ({ node, path }) => {
    try {
      const data = await handle.readFile(path)
      if (data.length > limits.fileBytes) return
      node.data = data
      node.size = data.length
    } catch { /* stays unheld */ }
  })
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
      for (let at = 0; at < bytes.length; at += CHUNK) await handle.write({ position: at, data: bytes.subarray(at, at + CHUNK) })
      await handle.sync()
    },
    tail: Promise.resolve(),
    failed: new Map(),
    queued: new Set()
  }
  const wrapped = heldFile(held, handle, kept)
  picks.set(wrapped, held)
  return registerPickedFile(wrapped, kept)
}

/** Reads what fits of a picked file and answers its stand-in path. A file that cannot be read is picked all the same. */
export async function holdPickedFile (handle: FileHandle, name: string, report: ReportWrite, limits: HoldLimits = HOLD_LIMITS): Promise<string> {
  let node: Node = { kind: 'gone' }
  try {
    const stat = await handle.stat()
    node = fileNode(stat)
    if (stat.size <= limits.fileBytes) node.data = await readWhole(handle, stat.size)
  } catch { /* stays unheld */ }
  return registerHeldFile(handle, name, node, report, limits)
}

/** A file that starts empty, held at once: what a save dialog that answers at once makes. */
export function holdEmptyFile (handle: FileHandle, name: string, report: ReportWrite, limits: HoldLimits = HOLD_LIMITS): string {
  return registerHeldFile(handle, name, fileNode({ size: 0, mtimeMs: Date.now() }, new Uint8Array(0)), report, limits)
}

/** Lists a picked folder, reads what fits and answers its stand-in path. */
export async function holdPickedDirectory (handle: DirectoryHandle, report: ReportWrite, limits: HoldLimits = HOLD_LIMITS): Promise<string> {
  const root: FolderNode = { kind: 'folder', mtimeMs: Date.now(), entries: undefined }
  await listFolder(handle, root, limits)
  const held: Held = {
    root,
    limits,
    report,
    put: async (relative, bytes) => { await handle.writeFile(relative, bytes) },
    tail: Promise.resolve(),
    failed: new Map(),
    queued: new Set()
  }
  const wrapped = heldFolder(held, handle)
  picks.set(wrapped, held)
  return registerPickedDirectory(wrapped)
}

// ---- The synchronous calls

const ERRNO = { ENOENT: -2, EBADF: -9, EACCES: -13, EEXIST: -17, ENOTDIR: -20, EISDIR: -21, ENOTEMPTY: -39, ENOSYS: -38 } as const
const DESCRIPTION = {
  ENOENT: 'no such file or directory',
  EBADF: 'bad file descriptor',
  EEXIST: 'file already exists',
  ENOTEMPTY: 'directory not empty',
  EACCES: 'permission denied',
  ENOTDIR: 'not a directory',
  EISDIR: 'illegal operation on a directory',
  ENOSYS: 'function not implemented'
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

function known (target: Target, path: string, syscall: string, instead: string): FileNode | FolderNode {
  const node = nodeAt(target.held, target.relative)
  if (node === 'unlisted') throw pickError('ENOSYS', syscall, path, `this folder was too large to list ahead: use ${instead}`)
  if (node === 'missing' || node.kind === 'gone') throw pickError('ENOENT', syscall, path)
  return node
}

/** The bytes of a picked file, a copy; `undefined` for a path that is no picked one. */
export function readPickedSync (path: string): Uint8Array | undefined {
  const instead = 'fs.promises.readFile'
  const target = targetOf(path, 'open', instead)
  if (target === undefined) return undefined
  const node = known(target, path, 'open', instead)
  if (node.kind === 'folder') throw pickError('EISDIR', 'read', path)
  if (node.data === undefined) throw pickError('ENOSYS', 'open', path, `this file was not read ahead: use ${instead}`)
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
  if (node.entries === undefined) throw pickError('ENOSYS', 'scandir', path, `this folder was too large to list ahead: use ${instead}`)
  return [...node.entries.keys()].sort()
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
  held.queued.delete(relative)
  void inOrder(held, async () => { await held.put(relative, copy) }).catch((error: unknown) => {
    held.failed.set(relative, error)
    forget(held, relative)
    held.report(`a write to the picked file ${path} failed`, error)
  })
  return true
}

/** A write made behind failed: the next write of the file throws it, and the program is told. */
function failedBehind (held: Held, relative: string, path: string): (error: unknown) => void {
  return (error) => {
    held.failed.set(relative, error)
    forget(held, relative)
    held.report(`a write to the picked file ${path} failed`, error)
  }
}

/** Writes what is held of `relative` after the changes before it: changes made before its turn come share the one write. */
function writeBehind (held: Held, relative: string, path: string): void {
  if (held.queued.has(relative)) return
  held.queued.add(relative)
  void inOrder(held, async () => {
    held.queued.delete(relative)
    const node = nodeAt(held, relative)
    if (typeof node === 'string' || node.kind !== 'file' || node.data === undefined) return
    await held.put(relative, node.data.slice(0, node.size))
  }).catch(failedBehind(held, relative, path))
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
  const exists = typeof found !== 'string' && found.kind !== 'gone'
  const writes = /[wa+]/.test(flags)
  if (exists && flags.includes('x')) throw pickError('EEXIST', 'open', path)
  if (exists && found.kind === 'folder' && writes) throw pickError('EISDIR', 'open', path)
  if (!exists && flags.startsWith('r')) throw pickError('ENOENT', 'open', path)
  if (!exists || flags.startsWith('w')) writePickedSync(path, new Uint8Array(0))

  const file = (syscall: string): FileNode & { data: Uint8Array } => {
    const node = known(target, path, syscall, instead)
    if (node.kind === 'folder') throw pickError('EISDIR', syscall, path)
    if (node.data === undefined) throw pickError('ENOSYS', syscall, path, `this file was not read ahead: use ${instead}`)
    return node as FileNode & { data: Uint8Array }
  }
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
      patch(held, changed('write', position + data.length), position, data)
      writeBehind(held, relative, path)
      return data.length
    },
    stat: () => statPickedSync(path) as FileStat,
    truncate: (length) => {
      resize(held, changed('ftruncate', length), length)
      writeBehind(held, relative, path)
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

/** Moves a name inside one picked folder; `false` where neither path is picked. */
export function renamePickedSync (from: string, to: string): boolean {
  const source = targetOf(from, 'rename', 'fs.promises.rename')
  const target = targetOf(to, 'rename', 'fs.promises.rename')
  if (source === undefined && target === undefined) return false
  if (source === undefined || target === undefined || source.held !== target.held) {
    throw Object.assign(new Error(`EXDEV: cross-device link not permitted, rename '${from}' -> '${to}'`), { code: 'EXDEV', errno: -18, syscall: 'rename', path: from, dest: to })
  }
  known(source, from, 'rename', 'fs.promises.rename')
  if (source.relative === '' || target.relative === '') throw pickError('EACCES', 'rename', from, 'a picked folder itself cannot be moved')
  if (placeOf(target.held, target.relative) === undefined) throw pickError('ENOENT', 'rename', to)
  changeNames(source, from, async (handle) => { await handle.rename(source.relative, target.relative) })
  return true
}
