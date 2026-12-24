// fs.watch and fs.promises.watch, over the notices fs/notices.ts collects:
// a watcher sees only what was written through this shim, by this context or
// another of the same app. In a folder the person picked, where other programs
// write too, the browser watches (watch-heard.ts), and where it cannot the shim
// looks every two seconds (watch-picked.ts).
// README.md's Design notes have the limits.

import { EventEmitter } from 'events'
import { Buffer } from 'buffer'
import { getOrivon } from '../orivon-global.js'
import { FORK_LIVENESS_SYMBOL } from '../worker/symbols.js'
import { existsSyncCore } from './core-sync.js'
import { confineSync, fsError, pathText, type PathLike } from './paths.js'
import { normalizeNoticePath, subscribe, type WatchKind } from './notices.js'
import { queueFromEventLoop } from '../uncaught.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { pickedPresenceSync, pickedTarget, type PickedTarget } from './picked.js'
import { watchPicked } from './watch-heard.js'
import { handleFrame } from '../async-context/handle-frame.js'

export interface WatchOptions {
  persistent?: boolean
  recursive?: boolean
  encoding?: string | null
  signal?: AbortSignal
}

export type WatchListener = (eventType: WatchKind, filename: string | Buffer) => void

interface Liveness { ref: () => void, unref: () => void }

function forkLiveness (): Liveness | undefined {
  return (globalThis as unknown as Record<symbol, Liveness | undefined>)[FORK_LIVENESS_SYMBOL]
}

/** The name an event carries, from `watched`'s point of view, or undefined when the changed path is not one this watcher covers. */
export function filenameFor (watched: string, changed: string, recursive: boolean): string | undefined {
  const parts = changed.split('/')
  const base = parts[parts.length - 1] ?? ''
  if (changed === watched) return base
  const parent = parts.slice(0, -1).join('/')
  if (parent === watched) return base
  if (recursive && (watched === '' || changed.startsWith(`${watched}/`))) return watched === '' ? changed : changed.slice(watched.length + 1)
  return undefined
}

export class FSWatcher extends EventEmitter {
  readonly #watched: string
  readonly #recursive: boolean
  readonly #buffer: boolean
  readonly #frame = handleFrame('FSEVENTWRAP', this)
  #unsubscribe: (() => void) | undefined
  #referenced = false
  #closed = false

  constructor (watched: string, options: WatchOptions, picked?: PickedTarget) {
    super()
    this.#watched = watched
    this.#recursive = options.recursive === true
    this.#buffer = options.encoding === 'buffer'
    const tell = (kind: WatchKind, filename: string): void => { this.#frame.call(() => { this.emit('change', kind, this.#buffer ? Buffer.from(filename) : filename) }) }
    this.#unsubscribe = picked !== undefined
      ? watchPicked(picked, this.#recursive, watched.split('/').pop() ?? watched,
        (kind, name) => { queueFromEventLoop(() => { if (!this.#closed) tell(kind, name) }) },
        (error) => { queueFromEventLoop(() => { this.#fail(error) }) })
      : subscribe((path, kind, others) => {
        const filename = filenameFor(this.#watched, path, this.#recursive) ?? (others?.includes(this.#watched) === true ? this.#watched.split('/').pop() : undefined)
        if (filename !== undefined) tell(kind, filename)
      })
    if (options.persistent !== false) this.ref()
    const { signal } = options
    if (signal !== undefined) {
      if (signal.aborted) process.nextTick(() => { this.close() })
      else signal.addEventListener('abort', () => { this.close() }, { once: true })
    }
  }

  /** Keeps the forked child alive while the watcher is open, as Node's persistent watcher keeps its process. */
  ref (): this {
    if (!this.#referenced && !this.#closed) {
      this.#referenced = true
      forkLiveness()?.ref()
    }
    return this
  }

  unref (): this {
    if (this.#referenced) {
      this.#referenced = false
      forkLiveness()?.unref()
    }
    return this
  }

  close (): void {
    if (this.#closed) return
    this.#shut()
    this.#frame.end()
    queueFromEventLoop(() => { this.emit('close') })
  }

  #shut (): void {
    this.unref()
    this.#closed = true
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
  }

  /** The watch cannot go on: Node closes its handle and emits `'error'`, with no `'close'`. */
  #fail (error: Error): void {
    if (this.#closed) return
    this.#shut()
    try {
      this.#frame.call(() => { this.emit('error', error) })
    } finally {
      this.#frame.end()
    }
  }
}

Object.defineProperty(FSWatcher, 'name', { value: 'FSWatcher', configurable: true })

function watchedPath (path: PathLike): string {
  // A hard link's name is watched as itself: a write through any name of its file is told under each (notices.ts).
  const confined = normalizeNoticePath(confineSync(path, 'watch', 'fs.watch', 'names'))
  if (!existsSyncCore(path, (target) => getOrivon().fs.readFileSync(target))) {
    throw fsError('ENOENT', 'no such file or directory', 'watch', pathText(path))
  }
  return confined
}

/** What a watcher of `path` is made with: a picked path is polled, any other is told by the notices. */
function watchedAt (path: PathLike, options: WatchOptions): [string, WatchOptions, (PickedTarget | undefined)?] {
  const text = pathText(path)
  if (resolvePickedPath(text) === undefined) return [watchedPath(path), options]
  if (pickedPresenceSync(path) === 'absent') throw fsError('ENOENT', 'no such file or directory', 'watch', text)
  return [text, options, pickedTarget(path, 'watch')]
}

export function watch (path: PathLike, listenerOrOptions?: WatchOptions | string | WatchListener | null, maybeListener?: WatchListener): FSWatcher {
  const listener = typeof listenerOrOptions === 'function' ? listenerOrOptions : maybeListener
  const options: WatchOptions = typeof listenerOrOptions === 'string'
    ? { encoding: listenerOrOptions }
    : (typeof listenerOrOptions === 'object' && listenerOrOptions !== null ? listenerOrOptions : {})
  const watcher = new FSWatcher(...watchedAt(path, options))
  if (listener !== undefined) watcher.on('change', listener)
  return watcher
}

export interface WatchEvent { eventType: WatchKind, filename: string | Buffer }

/** fs.promises.watch: an async iterator of events until the signal aborts or the loop is left. */
export function watchPromise (path: PathLike, options: WatchOptions = {}): AsyncIterable<WatchEvent> {
  return {
    [Symbol.asyncIterator] (): AsyncIterator<WatchEvent> {
      const watcher = watch(path, options)
      const queue: WatchEvent[] = []
      let wake: (() => void) | undefined
      let done = false
      let failure: Error | undefined
      watcher.on('change', (eventType: WatchKind, filename: string | Buffer) => { queue.push({ eventType, filename }); wake?.() })
      watcher.on('close', () => { done = true; wake?.() })
      watcher.on('error', (error: Error) => { failure = error; wake?.() })
      return {
        async next (): Promise<IteratorResult<WatchEvent>> {
          for (;;) {
            const event = queue.shift()
            if (event !== undefined) return { value: event, done: false }
            if (failure !== undefined) {
              const error = failure
              failure = undefined
              done = true
              throw error
            }
            if (done) {
              if (options.signal?.aborted === true) throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' })
              return { value: undefined, done: true }
            }
            await new Promise<void>((resolve) => { wake = resolve })
          }
        },
        async return (): Promise<IteratorResult<WatchEvent>> {
          watcher.close()
          return { value: undefined, done: true }
        }
      }
    }
  }
}
