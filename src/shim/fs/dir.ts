// `fs.Dir` and the three `opendir` calls (`fs.opendir`, `fs.promises.opendir`, `fs.opendirSync`), over the listing
// `readdir` makes. orivon.fs has no open directory to keep, so a Dir holds the entries of that one listing, as the `Dirent`
// objects `readdir(path, { withFileTypes: true })` gives, and hands them out in order, `bufferSize` at a time as Node's
// handle does; a file added to the folder afterwards is not seen. The listing goes through core.ts's doReaddir and
// core-sync.ts's doReaddirSync, so a path that is missing, a file, the root, one above the root or a pick fails at open
// exactly as `readdir` fails it, with `opendir` as the syscall Node names, and the synchronous form works where
// `readdirSync` does.
//
// `recursive` walks as Node's Dir does, which is not depth first: a folder met while reading is opened at that moment, and
// its entries are read one batch at a time, in turn with the batches of the folders opened before it, behind the entries
// already read. The order therefore depends on `bufferSize`, and the shim reproduces it. `encoding` is the one Node reads
// the names in: a `Buffer` for `buffer`, a string in that encoding for the others. A folder that is met is listed when its
// entry is read; one that cannot be listed fails that read, and the entry is lost, as in Node. Each folder met is listed through
// the same `readdir` calls as the first, so confinement, the root and the folders above it behave as they do there, and a link is
// a symlink `Dirent`: it is listed and never opened.
//
// A read takes its entry when it is called, as Node's takes one from the entries it holds, and `readSync` and `closeSync` answer
// at once. The one asynchronous step is the listing of a folder a recursive read met: while it runs the synchronous calls are
// refused (`ERR_DIR_CONCURRENT_OPERATION`) and reads and closes asked meanwhile wait their turn, in order. A `close()` that waits
// refuses every read asked after it, so a closed Dir hands out nothing.

import { Buffer } from 'buffer'
import { join } from 'path/posix'
import { direntNamed, type NodeDirent } from './stats.js'
import { doReaddir } from './core.js'
import { doReaddirSync } from './core-sync.js'
import { getOptions, validateInteger } from './arguments.js'
import { validatedPath } from './argument-checks.js'
import { pathText, type PathLike } from './paths.js'
import type { NodeCallback } from './handle.js'
import { codedError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'
import { fromEventLoop } from '../uncaught.js'

/** The options of an `opendir` call: `recursive` is read as a truth value, `bufferSize` must be an integer from 1 up to 2^32 - 1. */
export interface OpendirOptions { encoding?: string | null, bufferSize?: number, recursive?: boolean }

const DEFAULT_BUFFER_SIZE = 32
const MAX_BUFFER_SIZE = 4294967295

type DirPath = string | Uint8Array

/** What a Dir reads its folders with: the listing of one folder, asynchronously or not, as the Dirents of that folder. */
export interface DirSource {
  /** The folder the Dir was opened on, listed. */
  readonly entries: readonly NodeDirent[]
  list (path: string): Promise<readonly NodeDirent[]>
  listSync (path: string): readonly NodeDirent[]
}

/** A folder being read: its listing, and how much of it has been handed on. */
interface Folder {
  readonly entries: readonly NodeDirent[]
  at: number
}

function dirClosed (): Error & { code: string } {
  return codedError(Error, 'ERR_DIR_CLOSED', 'Directory handle was closed')
}

function concurrentOperation (): Error & { code: string } {
  return codedError(Error, 'ERR_DIR_CONCURRENT_OPERATION', 'Cannot do synchronous work on directory handle with concurrent asynchronous operations')
}

function assertCallback (callback: unknown): asserts callback is (...args: never[]) => void {
  if (typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
}

/** The next `size` entries of a folder, `null` once all have been given. */
function takeBatch (folder: Folder, size: number): NodeDirent[] | null {
  if (folder.at >= folder.entries.length) return null
  const batch = folder.entries.slice(folder.at, folder.at + size)
  folder.at += batch.length
  return batch
}

export class Dir {
  readonly #path: DirPath
  readonly #recursive: boolean
  readonly #bufferSize: number
  readonly #source: DirSource
  readonly #main: Folder
  /** Folders opened by a recursive read, each read a batch at a time and put back at the end until it is empty. */
  readonly #queue: Folder[] = []
  /** Entries read and not yet handed out. */
  readonly #buffered: NodeDirent[] = []
  #closed = false
  /** `close()` was asked and has not yet run, because a folder was being listed: nothing is handed out from here on. */
  #closeAsked = false
  /** A folder met by a recursive read is being listed: the one asynchronous step of a read here, since every other listing is in memory. */
  #listing = false
  /** What was asked while that listing was in flight, in order, and starts when it ends. */
  readonly #waiting: Array<() => void> = []

  /** Node builds a Dir over a directory handle and refuses to without one (`new fs.Dir()` is ERR_MISSING_ARGS); the source of the listing stands for the handle here. */
  constructor (handle: DirSource | undefined, path: DirPath = '', options?: OpendirOptions | string | null) {
    if (handle === undefined || handle === null) throw codedError(TypeError, 'ERR_MISSING_ARGS', 'The "handle" argument must be specified')
    const given = { bufferSize: DEFAULT_BUFFER_SIZE, ...getOptions(options, { encoding: 'utf8' }) } as OpendirOptions & { bufferSize: number }
    validateInteger(given.bufferSize, 'options.bufferSize', 1, MAX_BUFFER_SIZE)
    this.#source = handle
    this.#main = { entries: handle.entries, at: 0 }
    this.#path = path
    this.#recursive = Boolean(given.recursive)
    this.#bufferSize = given.bufferSize
  }

  /** The path the directory was opened with. */
  get path (): DirPath { return this.#path }

  /** Node's `#processHandlerQueue`: a batch from the next folder opened by a recursive read, behind what is already read; whether there is anything to hand out. */
  #fromOpened (): boolean {
    while (this.#queue.length > 0) {
      const folder = this.#queue.shift() as Folder
      const batch = takeBatch(folder, this.#bufferSize)
      if (batch !== null) {
        this.#buffered.push(...batch)
        if (batch.length > 0) this.#queue.push(folder)
      }
      if (this.#buffered.length > 0) break
    }
    return this.#buffered.length > 0
  }

  /** The next entry read, `null` at the end: a batch of the main folder is read only when no folder opened has one to give. */
  #advance (): NodeDirent | null {
    if (!this.#fromOpened()) {
      const batch = takeBatch(this.#main, this.#bufferSize)
      if (batch === null) return null
      this.#buffered.push(...batch)
    }
    return this.#buffered.shift() ?? null
  }

  /** Where a folder met while reading is: Node joins its parent and its name, and refuses a `Buffer` of either. */
  #insideOf (entry: NodeDirent): string {
    if (typeof entry.parentPath !== 'string') throw invalidArgType('path', 'of type string', entry.parentPath)
    if (typeof entry.name !== 'string') throw invalidArgType('path', 'of type string', entry.name)
    return join(entry.parentPath, entry.name)
  }

  /** The next entry, taken now; a folder met by a recursive read is listed before the answer, and calls made meanwhile wait for it. */
  async #next (): Promise<NodeDirent | null> {
    const entry = this.#advance()
    if (entry !== null && this.#recursive && entry.isDirectory()) {
      const inside = this.#insideOf(entry)
      this.#listing = true
      try {
        this.#queue.push({ entries: await this.#source.list(inside), at: 0 })
      } finally {
        this.#listing = false
        queueMicrotask(() => { this.#drain() })
      }
    }
    return entry
  }

  #nextSync (): NodeDirent | null {
    const entry = this.#advance()
    if (entry !== null && this.#recursive && entry.isDirectory()) {
      this.#queue.push({ entries: this.#source.listSync(this.#insideOf(entry)), at: 0 })
    }
    return entry
  }

  /** Whether a listing is in flight or a call waits for one: what Node's Dir calls its operation queue, and what a synchronous call is refused during. */
  #busy (): boolean { return this.#listing || this.#waiting.length > 0 }

  /** Starts what waited for the listing, in order, until one of them meets a folder to list. */
  #drain (): void {
    while (!this.#listing) {
      const next = this.#waiting.shift()
      if (next === undefined) return
      next()
    }
  }

  /** Runs `operation` now, or, while a listing is in flight, after it and everything that asked before. */
  async #serially<T> (operation: () => Promise<T>): Promise<T> {
    if (!this.#busy()) return await operation()
    return await new Promise<T>((resolve, reject) => {
      this.#waiting.push(() => { operation().then(resolve, reject) })
    })
  }

  /**
   * A promise of the next entry, rejected `ERR_DIR_CLOSED` once closed or once a close was asked; with a callback, `(error, entry)`
   * later. The entry is taken when `read` is called unless a folder is being listed, as Node's buffered entries are. A closed Dir
   * throws at once from the callback form, as Node's does.
   */
  read (): Promise<NodeDirent | null>
  read (callback: NodeCallback<NodeDirent | null>): void
  read (callback?: NodeCallback<NodeDirent | null>): Promise<NodeDirent | null> | undefined {
    if (callback === undefined) {
      if (this.#closed || this.#closeAsked) return Promise.reject(dirClosed())
      return this.#serially(async () => await this.#next())
    }
    if (this.#closed) throw dirClosed()
    assertCallback(callback)
    if (this.#closeAsked) {
      fromEventLoop(() => { callback(dirClosed()) })
      return undefined
    }
    this.#serially(async () => await this.#next()).then(
      (entry) => { fromEventLoop(() => { callback(null, entry) }) },
      (error) => { fromEventLoop(() => { callback(error as Error) }) }
    )
    return undefined
  }

  /** The next entry, taken now; refused while a folder is being listed. */
  readSync (): NodeDirent | null {
    if (this.#closed) throw dirClosed()
    if (this.#busy()) throw concurrentOperation()
    return this.#nextSync()
  }

  #shut (): void {
    this.#closed = true
    this.#queue.length = 0
  }

  /** Closes the Dir: a promise, or a callback told later. A second close is `ERR_DIR_CLOSED`; one made while a folder is being listed waits for it. */
  close (): Promise<void>
  close (callback: NodeCallback<void>): void
  close (callback?: NodeCallback<void>): Promise<void> | undefined {
    const closing = async (): Promise<void> => {
      if (this.#closed) throw dirClosed()
      this.#shut()
    }
    if (callback === undefined) {
      if (this.#closed) return Promise.reject(dirClosed())
      if (!this.#busy()) {
        this.#shut()
        return Promise.resolve()
      }
      this.#closeAsked = true
      return this.#serially(closing)
    }
    assertCallback(callback)
    const settled = (error: Error | null): void => { fromEventLoop(() => { callback(error) }) }
    if (this.#busy()) {
      this.#closeAsked = true
      this.#serially(closing).then(() => { settled(null) }, (error) => { settled(error as Error) })
      return undefined
    }
    const failure = this.#closed ? dirClosed() : null
    this.#shut()
    process.nextTick(() => { settled(failure) })
    return undefined
  }

  /** Closes at once; refused while a folder is being listed. */
  closeSync (): void {
    if (this.#closed) throw dirClosed()
    if (this.#busy()) throw concurrentOperation()
    this.#shut()
  }

  /** Every entry still to come; the Dir is closed when the loop ends or is left by `break`. */
  async * entries (): AsyncGenerator<NodeDirent, void> {
    try {
      for (;;) {
        const entry = await this.read()
        if (entry === null) break
        yield entry
      }
    } finally {
      await this.close()
    }
  }

  [Symbol.asyncIterator] (): AsyncGenerator<NodeDirent, void> { return this.entries() }

  [Symbol.dispose] (): void {
    if (!this.#closed) this.closeSync()
  }

  async [Symbol.asyncDispose] (): Promise<void> {
    if (!this.#closed) await this.close()
  }
}

// Node's classes are called by these names; a minified bundle renames the class that makes each.
Object.defineProperty(Dir, 'name', { value: 'Dir', configurable: true })

/** What a call of `opendir` makes of its arguments, checked in Node's order: the path, then the options. */
interface OpenRequest {
  readonly path: PathLike
  /** The path as Node keeps it: a string as written, a `file:` URL as its path, a `Buffer` as it is. */
  readonly kept: DirPath
  readonly options: OpendirOptions | string | null | undefined
  readonly encoding: string
}

function requestOf (path: unknown, options: unknown): OpenRequest {
  const checked = validatedPath(path)
  const read = getOptions(options, { encoding: 'utf8' }) as OpendirOptions
  const kept = checked instanceof URL ? pathText(checked) : checked
  return { path: checked, kept, options: options as OpendirOptions | string | null | undefined, encoding: read.encoding ?? 'utf8' }
}

/** A name as `encoding` reads it: the bytes themselves for `buffer`, text in that encoding for any other but UTF-8. */
function nameIn (name: string, encoding: string): string | Uint8Array {
  const lower = encoding.toLowerCase()
  if (lower === 'utf8' || lower === 'utf-8') return name
  const bytes = Buffer.from(name)
  return lower === 'buffer' ? bytes : bytes.toString(encoding as BufferEncoding)
}

/** The entries of a listing as the folder was opened: the names in the encoding, the parent as it was written. */
function asOpened (entries: readonly NodeDirent[], parent: DirPath, encoding: string): readonly NodeDirent[] {
  return entries.map((entry) => direntNamed(entry, nameIn(entry.name, encoding), parent))
}

/** `readdir`'s own listing for a folder: every entry as a Dirent, the names as strings. */
const LISTING = { encoding: null, withFileTypes: true } as const

function openedAs (request: OpenRequest, entries: readonly NodeDirent[]): Dir {
  const { encoding } = request
  const source: DirSource = {
    entries: asOpened(entries, request.kept, encoding),
    list: async (path) => asOpened(await doReaddir(path, LISTING, 'opendir'), path, encoding),
    listSync: (path) => asOpened(doReaddirSync(path, LISTING, 'opendir', 'fs.opendirSync'), path, encoding)
  }
  return new Dir(source, request.kept, request.options)
}

/** `fs.promises.opendir(path[, options])`. */
export async function doOpendir (path: PathLike, options?: OpendirOptions | string | null): Promise<Dir> {
  const request = requestOf(path, options)
  return openedAs(request, await doReaddir(request.path, LISTING, 'opendir'))
}

/** `fs.opendirSync(path[, options])`. */
export function opendirSync (path: PathLike, options?: OpendirOptions | string | null): Dir {
  const request = requestOf(path, options)
  return openedAs(request, doReaddirSync(request.path, LISTING, 'opendir', 'fs.opendirSync'))
}

/** `fs.opendir(path[, options], callback)`; Node refuses a missing callback before it looks at the path, and a path or options it cannot use from the call itself. */
export function opendir (path: PathLike, callback: NodeCallback<Dir>): void
export function opendir (path: PathLike, options: OpendirOptions | string | null, callback: NodeCallback<Dir>): void
export function opendir (path: PathLike, ...args: readonly unknown[]): void {
  const callback = args.at(-1)
  assertCallback(callback)
  const done = callback as NodeCallback<Dir>
  const request = requestOf(path, args.length > 1 ? args[0] : undefined)
  doReaddir(request.path, LISTING, 'opendir').then(
    (entries) => { fromEventLoop(() => { done(null, openedAs(request, entries)) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}
