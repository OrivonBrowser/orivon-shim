// `fs.Dir` and the three `opendir` calls (`fs.opendir`, `fs.promises.opendir`, `fs.opendirSync`), over the listing
// `readdir` makes when the directory is opened. orivon.fs has no open directory to keep, so a Dir holds the entries of
// that one listing, as the `Dirent` objects `readdir(path, { withFileTypes: true })` gives, and hands them out in order;
// a file added to the folder afterwards is not seen. The listing goes through core.ts's doReaddir and core-sync.ts's
// doReaddirSync, so a path that is missing, a file, the root, one above the root or a pick fails at open exactly as
// `readdir` fails it, with `opendir` as the syscall Node names, and the synchronous form works where `readdirSync` does.

import type { NodeDirent } from './stats.js'
import { doReaddir, type ReaddirOptions } from './core.js'
import { doReaddirSync } from './core-sync.js'
import { pathText, type PathLike } from './paths.js'
import type { NodeCallback } from './handle.js'
import { encodingOf } from '../encoding.js'
import { codedError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'

/** `bufferSize` and `recursive` are accepted and change nothing: the whole folder is read at once, and one level, as `readdir` reads it. */
export interface OpendirOptions extends ReaddirOptions { bufferSize?: number, recursive?: boolean }

function dirClosed (): Error & { code: string } {
  return codedError(Error, 'ERR_DIR_CLOSED', 'Directory handle was closed')
}

function assertCallback (callback: unknown): asserts callback is (...args: never[]) => void {
  if (typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
}

export class Dir {
  readonly #path: string
  readonly #entries: readonly NodeDirent[]
  #next = 0
  #closed = false

  /** Node builds a Dir over a directory handle and refuses to without one (`new fs.Dir()` is ERR_MISSING_ARGS); the listing read at open stands for the handle here. */
  constructor (handle: readonly NodeDirent[] | undefined, path = '') {
    if (handle === undefined) throw codedError(TypeError, 'ERR_MISSING_ARGS', 'The "handle" argument must be specified')
    this.#entries = handle
    this.#path = path
  }

  /** The path the directory was opened with. */
  get path (): string { return this.#path }

  /** The next entry, or `null` once there is none. */
  #take (): NodeDirent | null {
    const entry = this.#entries[this.#next]
    if (entry === undefined) return null
    this.#next += 1
    return entry
  }

  /** A promise of the next entry, rejected `ERR_DIR_CLOSED` once closed; with a callback, `(error, entry)` later, and a closed Dir throws at once, as Node's does. */
  read (): Promise<NodeDirent | null>
  read (callback: NodeCallback<NodeDirent | null>): void
  read (callback?: NodeCallback<NodeDirent | null>): Promise<NodeDirent | null> | undefined {
    if (callback === undefined) return this.#closed ? Promise.reject(dirClosed()) : Promise.resolve(this.#take())
    if (this.#closed) throw dirClosed()
    assertCallback(callback)
    const entry = this.#take()
    queueFromEventLoop(() => { callback(null, entry) })
    return undefined
  }

  readSync (): NodeDirent | null {
    if (this.#closed) throw dirClosed()
    return this.#take()
  }

  /** Closes the Dir: a promise, or a callback told later. A second close is `ERR_DIR_CLOSED`. */
  close (): Promise<void>
  close (callback: NodeCallback<void>): void
  close (callback?: NodeCallback<void>): Promise<void> | undefined {
    if (callback === undefined) {
      if (this.#closed) return Promise.reject(dirClosed())
      this.#closed = true
      return Promise.resolve()
    }
    assertCallback(callback)
    const failure = this.#closed ? dirClosed() : null
    this.#closed = true
    queueFromEventLoop(() => { callback(failure) })
    return undefined
  }

  closeSync (): void {
    if (this.#closed) throw dirClosed()
    this.#closed = true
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

/** `readdir`'s own options for the listing: every entry as a Dirent, the encoding as `readdir` takes it. */
function listing (options: OpendirOptions | string | null | undefined): ReaddirOptions & { withFileTypes: true } {
  return { encoding: encodingOf(options) ?? null, withFileTypes: true }
}

/** `fs.promises.opendir(path[, options])`. */
export async function doOpendir (path: PathLike, options?: OpendirOptions | string | null): Promise<Dir> {
  return new Dir(await doReaddir(path, listing(options), 'opendir'), pathText(path))
}

/** `fs.opendirSync(path[, options])`. */
export function opendirSync (path: PathLike, options?: OpendirOptions | string | null): Dir {
  return new Dir(doReaddirSync(path, listing(options), 'opendir', 'fs.opendirSync'), pathText(path))
}

/** `fs.opendir(path[, options], callback)`; Node refuses a missing callback before it looks at the path. */
export function opendir (path: PathLike, callback: NodeCallback<Dir>): void
export function opendir (path: PathLike, options: OpendirOptions | string | null, callback: NodeCallback<Dir>): void
export function opendir (path: PathLike, ...args: readonly unknown[]): void {
  const callback = args.at(-1)
  assertCallback(callback)
  const done = callback as NodeCallback<Dir>
  doOpendir(path, args.length > 1 ? args[0] as OpendirOptions | string | null : undefined).then(
    (dir) => { fromEventLoop(() => { done(null, dir) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}
