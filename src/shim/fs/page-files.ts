// A file held open across synchronous calls on a page's main thread, whose blocking channel has only calls by path. The
// helper of sync-agent.ts holds the real handle. The page keeps the bytes it has read and posts each write to the helper
// at once, without waiting: `fsync`, `close` and `ftruncate` wait for the helper's answer, and so does anything else that
// would read or replace those bytes. A write that fails is thrown by the next call on its descriptor. Before the helper is
// up, or where a page has none, a file of 2 MiB or less is held whole and written back by path at the end of each
// microtask and before every other call that could see it. README.md, "Descriptors on the page".

import type { FileHandle } from '../../contracts/handles.js'
import { onPageHiding, PAGE_CAP, askAgent, noteLarge, postAgent, readyAgent, spin, startSyncAgent, writeLarge } from './sync-agent.js'
import { heldBytes } from './held-writes.js'
import { whileHeldSync } from './while-held.js'
import { callDeadline, refuseLate } from '../worker/call-deadline.js'
import type { SyncFileHandleWire, SyncOrivonFs } from './sync-orivon.js'
import { pageHooks } from './page-hooks.js'
import { diskPathNow } from './disk-names.js'
import { isRootPath } from './root-path.js'
import { OrivonFsUnsupportedError } from './unsupported.js'

/** The unit a large file is read and kept in; a read in sequence asks three at once, which one reply carries. */
const BLOCK = 512 * 1024
const AHEAD = 3
/** The bytes of files a page keeps, the oldest block dropped first. */
const CACHE_MAX = 64 * 1024 * 1024
/** Posted and not yet acknowledged: past either, the page waits for the helper, so its queue cannot grow without end. */
const UNACKED_BYTES = 8 * 1024 * 1024
const UNACKED_WRITES = 1024

type Stat = ReturnType<SyncOrivonFs['stat']>
interface Bytes { data: Uint8Array, length: number }

/** What the descriptors open on one file share. */
interface Shared {
  path: string
  /** The path no longer names this file: it was removed, or another was renamed over it. */
  gone: boolean
  readonly dir: boolean
  /** `agent`: the helper holds the handles. `path`: the file is held whole in `whole`. */
  mode: 'agent' | 'path'
  /** -1 while unknown. */
  size: number
  mtime: number | undefined
  /** The task the size and the cached bytes were last checked in. */
  checked: number
  readonly blocks: Map<number, Bytes>
  whole: Bytes | undefined
  dirty: boolean
  readonly files: Set<OpenPageFile>
}

interface OpenPageFile {
  readonly id: number
  readonly shared: Shared
  readonly flags: string
  /** The helper that holds this descriptor's handle. */
  holder: object | undefined
  /** The writes posted and not acknowledged, kept so they can be written by path if the helper dies. */
  journal: Array<{ position: number, data: Uint8Array, before: number | undefined }>
  error: unknown
  closed: boolean
  readEnd: number
}

let channel: SyncOrivonFs
/** `twin`, whose looks at a file wait while somebody else has it: here, since a failure a descriptor holds is thrown once, and a caller that asks again would lose it. */
const patient = (twin: SyncOrivonFs): SyncOrivonFs => ({
  ...twin,
  stat: (path) => whileHeldSync(() => twin.stat(path), spin),
  readFile: (path) => whileHeldSync(() => twin.readFile(path), spin)
})
const registry = new Map<string, Shared>()
const byId = new Map<number, OpenPageFile>()
/** The descriptors with a message the helper has not acknowledged. */
const unacked = new Set<OpenPageFile>()
let unackedBytes = 0
let unackedWrites = 0
const cache = new Map<Bytes, { shared: Shared, index: number }>()
let cached = 0
let nextId = 1

let epoch = 0
let armed = false

/** A number that changes with each task of the event loop. */
function task (): number {
  if (!armed) {
    armed = true
    setTimeout(() => { armed = false; epoch += 1 }, 0)
  }
  return epoch
}

function failure (code: string, message: string, platformCode: string): Error {
  return Object.assign(new Error(message), { name: 'OrivonError', code, platformCode })
}

const badDescriptor = (): Error => failure('invalid', 'bad file descriptor', 'EBADF')
const isFolder = (): Error => failure('invalid', 'illegal operation on a directory', 'EISDIR')
const lost = (): Error => failure('internal', 'the synchronous helper died with writes it had not confirmed', 'EIO')

function tooLarge (): Error {
  noteLarge()
  return new OrivonFsUnsupportedError(
    'fs.openSync',
    'a file over 2 MiB held open on the page needs the synchronous helper, which is not running here',
    'ERR_ORIVON_FS_SYNC_UNSUPPORTED'
  )
}

function statOf (path: string): Stat | undefined {
  try {
    return channel.stat(path)
  } catch (error) {
    if ((error as { code?: unknown }).code === 'notFound') return undefined
    throw error
  }
}

/** The host's whole-file write makes the folders above a file, where Node fails `ENOENT`. */
function assertParent (path: string): void {
  const slash = path.lastIndexOf('/')
  // The root is always there, under any spelling, and is not asked of the browser (root.ts).
  if (slash <= 0 || isRootPath(path.slice(0, slash))) return
  const folder = statOf(path.slice(0, slash))
  if (folder === undefined) throw failure('notFound', 'no such file or directory', 'ENOENT')
  if (!folder.isDirectory) throw failure('invalid', 'not a directory', 'ENOTDIR')
}

const under = (path: string, folder: string | undefined): boolean => folder === undefined || path === folder || path.startsWith(`${folder}/`)
const sharedUnder = (folder: string | undefined): Shared[] => [...registry.values()].filter((shared) => under(shared.path, folder))

// ---- the cache -----------------------------------------------------------

function drop (shared: Shared): void {
  for (const block of shared.blocks.values()) {
    cached -= block.data.length
    cache.delete(block)
  }
  shared.blocks.clear()
}

function keep (shared: Shared, index: number, block: Bytes): void {
  const old = shared.blocks.get(index)
  if (old !== undefined) { cached -= old.data.length; cache.delete(old) }
  shared.blocks.set(index, block)
  cache.set(block, { shared, index })
  cached += block.data.length
  for (const [oldest, at] of cache) {
    if (cached <= CACHE_MAX || oldest === block) break
    cache.delete(oldest)
    at.shared.blocks.delete(at.index)
    cached -= oldest.data.length
  }
}

/** `into` with `data` at `at`, in a larger buffer when it has to be. The bytes between its end and `at` are zeros. */
function place (into: Bytes, at: number, data: Uint8Array, most: number): void {
  const end = at + data.length
  if (end > into.data.length) {
    const grown = new Uint8Array(Math.min(most, Math.max(end, into.data.length * 2, 4096)))
    grown.set(into.data.subarray(0, into.length))
    into.data = grown
  }
  into.data.set(data, at)
  into.length = Math.max(into.length, end)
}

/** A write into the blocks the page holds, and into new ones past the old end; a block it does not hold stays unread. */
function patch (shared: Shared, position: number, data: Uint8Array): void {
  for (let index = Math.floor(position / BLOCK); index * BLOCK < position + data.length; index++) {
    const start = index * BLOCK
    let block = shared.blocks.get(index)
    if (block === undefined) {
      if (start < shared.size) continue
      block = { data: new Uint8Array(0), length: 0 }
    }
    const from = Math.max(position, start)
    const before = block.data.length
    place(block, from - start, data.subarray(from - position, Math.min(position + data.length, start + BLOCK) - position), BLOCK)
    if (shared.blocks.get(index) === block) cached += block.data.length - before
    else keep(shared, index, block)
  }
}

function invalidate (shared: Shared): void {
  flush(shared)
  drop(shared)
  // A file with no name left is read from the copy the page holds: its path is nothing, or another file.
  if (!shared.gone) shared.whole = undefined
  shared.checked = -1
  shared.size = -1
  shared.mtime = undefined
}

// ---- the helper ----------------------------------------------------------

function acknowledged (file: OpenPageFile): void {
  for (const write of file.journal) unackedBytes -= write.data.length
  unackedWrites -= file.journal.length
  file.journal = []
  unacked.delete(file)
}

/** Waits for everything posted so far, and takes the failures the helper met. */
function barrier (): void {
  if (unacked.size === 0) return
  if (readyAgent() === undefined) { recover(); return }
  let reply: Uint8Array
  try {
    reply = askAgent(channel, { op: 'barrier' }, unackedBytes)
  } catch (error) {
    if (readyAgent() !== undefined) throw error
    recover()
    return
  }
  for (const [id, met] of JSON.parse(new TextDecoder().decode(reply)) as Array<[number, { code?: string, platformCode?: string, message?: string }]>) {
    const file = byId.get(id)
    if (file !== undefined) file.error ??= failure(met.code ?? 'internal', met.message ?? 'the write failed', met.platformCode ?? 'EIO')
  }
  for (const file of [...unacked]) acknowledged(file)
}

/**
 * The helper is gone. Each posted write it never confirmed is written by path, where the file still has its path and fits
 * the channel; where it cannot be, the descriptor's next call throws.
 */
function recover (): void {
  for (const shared of [...registry.values(), ...[...byId.values()].map((file) => file.shared).filter((each) => each.gone)]) {
    if (shared.mode !== 'agent') continue
    const writes = [...shared.files].flatMap((file) => file.journal.map((write) => ({ file, ...write })))
    drop(shared)
    shared.mode = 'path'
    if (!shared.gone) shared.whole = undefined
    shared.checked = -1
    for (const file of shared.files) file.holder = undefined
    if (writes.length === 0) continue
    try {
      if (shared.gone || channel.stat(shared.path).size > PAGE_CAP) throw lost()
      for (const { before } of writes) refuseLate(before)
      const whole: Bytes = { data: channel.readFile(shared.path).slice(), length: 0 }
      whole.length = whole.data.length
      for (const { file, position, data } of writes) {
        // An appended piece the helper did write is already there; any other goes to the end.
        const appends = file.flags.includes('a')
        const there = whole.data.subarray(position, position + data.length)
        if (appends && there.length === data.length && data.every((byte, i) => there[i] === byte)) continue
        place(whole, appends ? whole.length : position, data, PAGE_CAP)
        if (whole.length > PAGE_CAP) throw lost()
      }
      pageHooks.write(channel, shared.path, whole.data.subarray(0, whole.length))
    } catch {
      for (const { file } of writes) file.error ??= lost()
    }
  }
  for (const file of [...unacked]) acknowledged(file)
}

/** Posts the open of the helper's handle for `file`, once per helper. */
function hold (file: OpenPageFile): void {
  const helper = readyAgent()
  if (helper === undefined || file.holder === helper || file.shared.dir) return
  postAgent({ op: 'open', id: file.id, path: diskPathNow(file.shared.path), flags: reopen(file.flags) })
  file.holder = helper
  unacked.add(file)
}

/** A call that waits for the helper's answer, which also confirms what `file` posted before it. */
function ask (file: OpenPageFile, request: Record<string, unknown>, bytes = 0): Uint8Array {
  hold(file)
  try {
    return askAgent(channel, { ...request, id: file.id }, bytes + unackedBytes)
  } finally {
    if (readyAgent() !== undefined) acknowledged(file)
  }
}

/** The mode the next call on `shared` works in: the helper once it is up, and by path again once it is gone. */
function settleMode (shared: Shared): void {
  const helper = readyAgent()
  if (shared.mode === 'agent') {
    if (helper === undefined || [...shared.files].some((file) => file.holder !== undefined && file.holder !== helper)) recover()
  } else if (helper !== undefined && !shared.gone && !shared.dir) {
    flush(shared)
    shared.mode = 'agent'
    shared.whole = undefined
    shared.checked = -1
  }
}

function raise (file: OpenPageFile): void {
  if (file.error === undefined) return
  const error = file.error
  file.error = undefined
  throw error
}

/** `operation` on `file`, run again by path when the helper dies under it. */
function run<T> (file: OpenPageFile, operation: () => T): T {
  if (file.closed) throw badDescriptor()
  startSyncAgent()
  settleMode(file.shared)
  raise(file)
  try {
    return operation()
  } catch (error) {
    if (file.shared.mode !== 'agent' || readyAgent() !== undefined) throw error
    recover()
    raise(file)
    return operation()
  }
}

// ---- held whole, by path ---------------------------------------------------

let flushQueued = false

function flush (shared: Shared): void {
  if (!shared.dirty) return
  shared.dirty = false
  if (shared.gone || shared.whole === undefined) return
  try {
    pageHooks.write(largeChannel(), shared.path, shared.whole.data.subarray(0, shared.whole.length))
    shared.checked = -1
  } catch (error) {
    for (const file of shared.files) file.error ??= error
  }
}

/** The channel, with a whole file past its cap written as `writeFileSync` writes one. */
function largeChannel (): SyncOrivonFs {
  const under = channel
  return { ...under, writeFile: (path, data) => { if (data.length > PAGE_CAP) writeLarge(under, path, data); else under.writeFile(path, data) } }
}

function changed (shared: Shared): void {
  shared.dirty = true
  if (flushQueued) return
  flushQueued = true
  queueMicrotask(() => {
    flushQueued = false
    for (const each of registry.values()) flush(each)
  })
}

/** The bytes of the file, read again in a new task unless the page holds writes of its own or the file has no path left. */
function whole (shared: Shared): Bytes {
  if (shared.whole !== undefined && (shared.dirty || shared.gone || shared.checked === task())) return shared.whole
  if (shared.gone) throw failure('internal', 'the file was removed or replaced, and the page holds no copy of it', 'EIO')
  const stat = channel.stat(shared.path)
  const data = stat.size > PAGE_CAP ? heldBytes(shared.path, stat) : channel.readFile(shared.path).slice()
  if (data === undefined) throw tooLarge()
  shared.whole = { data, length: data.length }
  shared.size = data.length
  shared.checked = task()
  return shared.whole
}

// ---- reading and writing ---------------------------------------------------

/** Checks size and cached bytes against the disk, once a task, or now when `force`. */
function refresh (file: OpenPageFile, force = false): void {
  const { shared } = file
  if (!force && shared.size >= 0 && shared.checked === task()) return
  if ([...shared.files].some((each) => each.journal.length > 0)) barrier()
  const stat = (shared.gone ? undefined : statOf(shared.path)) ?? agentStat(file)
  if (stat.size !== shared.size || stat.mtimeMs !== shared.mtime) drop(shared)
  shared.size = stat.size
  shared.mtime = stat.mtimeMs
  shared.checked = task()
}

function agentStat (file: OpenPageFile): Stat {
  return JSON.parse(new TextDecoder().decode(ask(file, { op: 'fstat' }))) as Stat
}

/** The block at `index`: a file the channel carries whole is read whole, a larger one in parts through the helper. */
function fetch (file: OpenPageFile, index: number, sequential: boolean): Bytes {
  const { shared } = file
  if (shared.size <= PAGE_CAP && !shared.gone) {
    if ([...shared.files].some((each) => each.journal.length > 0)) barrier()
    try {
      const data = channel.readFile(shared.path)
      for (let at = 0; at * BLOCK < data.length; at++) {
        const part = data.slice(at * BLOCK, (at + 1) * BLOCK)
        keep(shared, at, { data: part, length: part.length })
      }
      return shared.blocks.get(index) ?? { data: new Uint8Array(0), length: 0 }
    } catch (error) {
      // Removed or grown by another realm since: the helper's handle still reads it.
      const { code } = error as { code?: unknown }
      if (code !== 'notFound' && code !== 'limit') throw error
    }
  }
  const length = (sequential ? AHEAD : 1) * BLOCK
  const reply = ask(file, { op: 'pread', position: index * BLOCK, length }, length)
  let first: Bytes = { data: new Uint8Array(0), length: 0 }
  for (let at = 0; at * BLOCK < reply.length; at++) {
    const part = reply.slice(at * BLOCK, (at + 1) * BLOCK)
    const block = { data: part, length: part.length }
    if (at === 0) first = block
    keep(shared, index + at, block)
  }
  return first
}

function readAt (file: OpenPageFile, position: number, length: number): Uint8Array {
  const { shared } = file
  if (shared.dir) throw isFolder()
  if (shared.mode === 'path') {
    const held = whole(shared)
    return held.data.slice(position, Math.max(position, Math.min(position + length, held.length)))
  }
  refresh(file)
  // At the end the file is always asked again: a program may be following a log.
  if (position + length > shared.size) refresh(file, true)
  const end = Math.min(position + length, shared.size)
  const out = new Uint8Array(Math.max(0, end - position))
  const sequential = position === file.readEnd && position > 0
  for (let index = Math.floor(position / BLOCK); index * BLOCK < end; index++) {
    const start = index * BLOCK
    let block = shared.blocks.get(index)
    if (block === undefined) block = fetch(file, index, sequential)
    else {
      const at = cache.get(block)!
      cache.delete(block)
      cache.set(block, at)
    }
    const from = Math.max(position, start)
    const to = Math.min(end, start + BLOCK, start + block.length)
    if (to > from) out.set(block.data.subarray(from - start, to - start), from - position)
  }
  file.readEnd = position + out.length
  return out
}

function writeAt (file: OpenPageFile, position: number, data: Uint8Array): number {
  const { shared, flags } = file
  if (shared.dir || !writable(flags)) throw badDescriptor()
  if (data.length === 0) return 0
  const appends = flags.includes('a')
  if (shared.mode === 'path') {
    const held = whole(shared)
    const at = appends ? held.length : position
    // Past the cap the whole file is held and written as one large write, which needs no helper.
    place(held, at, data, Number.MAX_SAFE_INTEGER)
    shared.size = held.length
    changed(shared)
    return data.length
  }
  if (shared.size < 0) refresh(file, true)
  // A copy: the caller may reuse its buffer at once, and the helper's dying must not lose what it held.
  const own = new Uint8Array(data.length)
  own.set(data)
  const at = appends ? shared.size : position
  hold(file)
  postAgent({ op: 'pwrite', id: file.id, position: at, data: own })
  file.journal.push({ position: at, data: own, before: callDeadline() })
  unacked.add(file)
  unackedBytes += own.length
  unackedWrites += 1
  // Where another writer of an appended file left its end is not known here, so nothing cached of it is kept.
  if (appends) drop(shared)
  else patch(shared, at, own)
  shared.size = Math.max(shared.size, at + own.length)
  shared.mtime = undefined
  if (shared.size > PAGE_CAP) noteLarge()
  if (unackedBytes >= UNACKED_BYTES || unackedWrites >= UNACKED_WRITES) barrier()
  return own.length
}

function statFile (file: OpenPageFile): Stat {
  const { shared } = file
  if (shared.mode === 'path') {
    flush(shared)
    if (!shared.gone) return channel.stat(shared.path)
    return { size: whole(shared).length, isFile: true, isDirectory: false, mtimeMs: shared.mtime ?? Date.now() }
  }
  if ([...shared.files].every((each) => each.journal.length === 0)) {
    const stat = shared.gone ? undefined : statOf(shared.path)
    if (stat !== undefined) return stat
  } else barrier()
  raise(file)
  return agentStat(file)
}

function truncate (file: OpenPageFile, length: number): void {
  const { shared } = file
  if (shared.dir || !writable(file.flags)) throw failure('invalid', 'invalid argument', 'EINVAL')
  if (shared.mode === 'path') {
    const held = whole(shared)
    const data = new Uint8Array(length)
    data.set(held.data.subarray(0, Math.min(length, held.length)))
    shared.whole = { data, length }
    shared.size = length
    changed(shared)
    flush(shared)
    raise(file)
    return
  }
  ask(file, { op: 'ftruncate', length })
  drop(shared)
  shared.size = length
  shared.mtime = undefined
}

function syncFile (file: OpenPageFile): void {
  const { shared } = file
  if (shared.mode === 'path') {
    flush(shared)
    raise(file)
    return
  }
  if (shared.dir) return
  // A failure another descriptor of the file holds is its own to hear, but its bytes must be in before this one syncs.
  ask(file, { op: 'fsync' })
  raise(file)
}

function closeFile (file: OpenPageFile): void {
  if (file.closed) throw badDescriptor()
  const { shared } = file
  try {
    settleMode(shared)
    if (shared.mode === 'path') flush(shared)
    else if (file.journal.length > 0 || file.error !== undefined) {
      try {
        ask(file, { op: 'close' })
      } catch (error) {
        if (readyAgent() !== undefined) throw error
        recover()
      }
    } else if (file.holder !== undefined) postAgent({ op: 'close', id: file.id })
    raise(file)
  } finally {
    file.closed = true
    acknowledged(file)
    byId.delete(file.id)
    shared.files.delete(file)
    if (shared.files.size === 0) {
      drop(shared)
      if (registry.get(shared.path) === shared) registry.delete(shared.path)
    }
  }
}

// ---- opening -------------------------------------------------------------

const writable = (flags: string): boolean => flags.includes('+') || /[wa]/.test(flags)

/** The flags that open the helper's handle on a file the page has already made, truncated or refused. */
function reopen (flags: string): string {
  if (flags.includes('w')) return 'r+'
  if (flags.includes('a')) return flags.includes('+') ? 'a+' : 'a'
  return flags
}

export interface PageFileWire extends SyncFileHandleWire {
  /** What this file posted is waited for, before the handle of the callback family on the same descriptor reads or writes. */
  settle (): void
  /** That handle changed the file. */
  invalidate (): void
  /** That handle wrote `data` at `position`, or cut the file to `length`: a copy that is all there is of a file takes it too. */
  wrote (position: number, data: Uint8Array): void
  cut (length: number): void
}

/** The page's copy of a file that has no name left, so it cannot be read again. */
function onlyCopy (file: OpenPageFile): Bytes | undefined {
  return !file.closed && file.shared.gone ? file.shared.whole : undefined
}

function wireOf (file: OpenPageFile): PageFileWire {
  return {
    read: ({ position, length }) => run(file, () => readAt(file, position, length)),
    write: ({ position, data }) => run(file, () => writeAt(file, position, data)),
    stat: () => run(file, () => statFile(file)),
    truncate: (length) => { run(file, () => { truncate(file, length) }) },
    sync: () => { run(file, () => { syncFile(file) }) },
    close: () => { closeFile(file) },
    settle: () => {
      if (file.closed) return
      flush(file.shared)
      if (file.journal.length > 0) barrier()
    },
    invalidate: () => { if (!file.closed) invalidate(file.shared) },
    wrote: (position, data) => {
      const copy = onlyCopy(file)
      if (copy !== undefined) place(copy, file.flags.includes('a') ? copy.length : position, data, Number.MAX_SAFE_INTEGER)
    },
    cut: (length) => {
      const copy = onlyCopy(file)
      if (copy === undefined) return
      const data = new Uint8Array(length)
      data.set(copy.data.subarray(0, Math.min(length, copy.length)))
      Object.assign(copy, { data, length })
    }
  }
}

function sharedOf (path: string, dir: boolean): Shared {
  let shared = registry.get(path)
  if (shared !== undefined && shared.dir === dir) return shared
  shared = {
    path, gone: false, dir, mode: readyAgent() !== undefined && !dir ? 'agent' : 'path',
    size: -1, mtime: undefined, checked: -1, blocks: new Map(), whole: undefined, dirty: false, files: new Set()
  }
  registry.set(path, shared)
  return shared
}

function descriptor (shared: Shared, flags: string): OpenPageFile {
  const file: OpenPageFile = { id: nextId++, shared, flags, holder: undefined, journal: [], error: undefined, closed: false, readEnd: 0 }
  shared.files.add(file)
  byId.set(file.id, file)
  return file
}

/** `open` of `path` for a blocked page: the checks and the empty file by path, then the helper's handle. */
export function openPageFile (twin: SyncOrivonFs, path: string, flags: string): PageFileWire {
  channel = patient(twin)
  pageHooks.settle(path)
  const stat = statOf(path)
  if (stat?.isDirectory === true) {
    if (writable(flags)) throw isFolder()
    return wireOf(descriptor(sharedOf(path, true), flags))
  }
  if (stat !== undefined && flags.includes('x')) throw failure('exists', 'file already exists', 'EEXIST')
  if (stat === undefined && !/[wa]/.test(flags)) throw failure('notFound', 'no such file or directory', 'ENOENT')
  startSyncAgent()
  if (stat !== undefined && stat.size > PAGE_CAP) noteLarge()
  const helper = readyAgent()
  // Only the helper can make a file that must not exist, or one a second writer may be making now.
  const made = helper !== undefined && (flags.includes('x') || (stat === undefined && flags.includes('a')))
  if (stat === undefined) assertParent(path)
  if (!made && (stat === undefined || flags.includes('w'))) channel.writeFile(path, new Uint8Array(0))
  const shared = sharedOf(path, false)
  if (flags.includes('w') || stat === undefined) {
    drop(shared)
    shared.size = 0
    shared.mtime = undefined
    shared.whole = { data: new Uint8Array(0), length: 0 }
    shared.dirty = false
    shared.checked = task()
  } else if (shared.files.size === 0) {
    shared.size = stat.size
    shared.mtime = stat.mtimeMs
    shared.checked = task()
  }
  const file = descriptor(shared, flags)
  settleMode(shared)
  if (made) {
    file.holder = helper
    try {
      askAgent(channel, { op: 'open', id: file.id, path: diskPathNow(path), flags }, 0)
    } catch (error) {
      file.holder = undefined
      closeFile(file)
      throw error
    }
  } else if (shared.mode === 'agent') hold(file)
  return wireOf(file)
}

/**
 * The blocking side of a file the callback family has just opened: nothing is asked until a synchronous call uses it,
 * so an open no synchronous call follows costs the page nothing.
 */
export function attachPageFile (twin: SyncOrivonFs, path: string, flags: string): PageFileWire {
  channel = patient(twin)
  const shared = registry.get(path) ?? sharedOf(path, false)
  if (shared.files.size > 0) invalidate(shared)
  return wireOf(descriptor(shared, flags))
}

/** The callback family's handle beside a page file: each call of it sees what the synchronous one wrote, and the reverse. */
export function besidePageFile (handle: FileHandle, blocking: SyncFileHandleWire | undefined): FileHandle {
  const wire = blocking as Partial<PageFileWire> | undefined
  if (wire?.settle === undefined) return handle
  const page = wire as PageFileWire
  const before = <T>(call: () => Promise<T>): Promise<T> => { page.settle(); return call() }
  const after = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await before(call)
    } finally {
      page.invalidate()
    }
  }
  return {
    id: handle.id,
    closed: handle.closed,
    close: async () => { await handle.close() },
    read: async (options) => await before(async () => await handle.read(options)),
    write: async (options) => await after(async () => {
      const count = await handle.write(options)
      page.wrote(options.position, options.data.subarray(0, count))
      return count
    }),
    stat: async () => await before(async () => await handle.stat()),
    truncate: async (length) => { await after(async () => { await handle.truncate(length); page.cut(length) }) },
    sync: async () => { await before(async () => { await handle.sync() }) },
    readable: (options) => { page.settle(); return handle.readable(options) },
    writable: (options) => { page.settle(); return handle.writable(options) }
  }
}

// ---- what the calls by path tell ------------------------------------------

pageHooks.settle = (path) => {
  if (registry.size === 0) return
  const touched = sharedUnder(path)
  for (const shared of touched) flush(shared)
  if (touched.some((shared) => [...shared.files].some((file) => file.journal.length > 0))) barrier()
}

pageHooks.removing = (path) => {
  if (registry.size === 0) return
  for (const shared of sharedUnder(path)) {
    settleMode(shared)
    if (shared.dir) continue
    if (shared.mode === 'agent') for (const file of shared.files) hold(file)
    else {
      flush(shared)
      try { whole(shared) } catch { /* a file over the channel's cap with no helper cannot stay readable */ }
    }
  }
  barrier()
}

pageHooks.removed = (path) => {
  for (const shared of sharedUnder(path)) {
    shared.gone = true
    registry.delete(shared.path)
  }
}

pageHooks.moved = (from, to) => {
  if (registry.size === 0 || from === to) return
  pageHooks.removed(to)
  for (const shared of sharedUnder(from)) {
    registry.delete(shared.path)
    shared.path = `${to}${shared.path.slice(from.length)}`
    registry.set(shared.path, shared)
  }
}

pageHooks.written = (path) => {
  const shared = registry.get(path)
  if (shared !== undefined) invalidate(shared)
}

onPageHiding(() => { pageHooks.settle() })
