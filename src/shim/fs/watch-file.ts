// fs.watchFile and fs.unwatchFile, which poll with `stat` as Node does (libuv's `uv_fs_poll`): the first stat is made at
// once, the next one an interval after it began, and the listener hears `(curr, prev)` when the answer differs from the
// last good one, or when the stat starts or stops failing. A path that is not there reads as an all-zero `Stats`. One
// poller serves every listener of a path. Because this is a poll and not a notice (watch.ts), it also sees what was
// changed outside this shim; README.md's Design notes have what it does not see.

import { EventEmitter } from 'events'
import { resolve } from 'path/posix'
import { invalidArgType } from '../arg-errors.js'
import { queueFromEventLoop } from '../uncaught.js'
import { handleFrame } from '../async-context/handle-frame.js'
import { doStat } from './core.js'
import { hearPickedFile } from './watch-heard.js'
import { pathText, type PathLike } from './errors.js'
import { workingDirectory } from './paths.js'
import { pickedTarget } from './picked.js'
import { statsFor, zeroedStats, type NodeBigIntStats, type NodeStats } from './stats.js'
import { validateFunction, validateUint32, validatedPath } from './validators.js'

export interface WatchFileOptions {
  bigint?: boolean
  persistent?: boolean
  interval?: number
}

export type StatListener = (current: NodeStats | NodeBigIntStats, previous: NodeStats | NodeBigIntStats) => void
type NumberStatListener = (current: NodeStats, previous: NodeStats) => void
type BigIntStatListener = (current: NodeBigIntStats, previous: NodeBigIntStats) => void

/** Poll interval in milliseconds: Node keeps libev's 5007. */
const DEFAULT_INTERVAL = 5007
/** How often a path the browser watches is still asked about: a change made on a network drive may go unheard. */
const HEARD_INTERVAL = 60_000
/** The status `uv_fs_poll` keeps for a stat that failed without a number of its own: EIO. */
const UNKNOWN_FAILURE = -5

/** What a timer of this realm answers to `ref` and `unref`: Node's has both, a page's timer has them too (globals.ts). */
interface Timer { ref?: () => unknown, unref?: () => unknown }

/** One running poll: the state libuv keeps in its context. `busy` is 0 before the first answer, 1 after a good one, and the negative errno of the last failure. */
interface Poll {
  readonly path: string
  readonly interval: number
  startedAt: number
  busy: number
  lastGood: NodeStats | undefined
  timer: unknown
  /** Set while the browser's watch says when to look, and what stops that watch. */
  heard: boolean
  unhear: (() => void) | undefined
  /** A stat is being made, and another was asked for meanwhile. */
  looking: boolean
  again: boolean
}

/** The negative errno of a failed stat, which is how libuv tells one failure from the next. */
function statusOf (error: unknown): number {
  const errno = (error as { errno?: unknown } | null)?.errno
  return typeof errno === 'number' && errno < 0 ? errno : UNKNOWN_FAILURE
}

/** Node's `statbuf_eq`: the fields `uv_fs_poll` compares. A change of only the access time is no change. */
function sameStat (a: NodeStats, b: NodeStats): boolean {
  return a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs && a.birthtimeMs === b.birthtimeMs && a.size === b.size &&
    a.mode === b.mode && a.uid === b.uid && a.gid === b.gid && a.ino === b.ino && a.dev === b.dev
}

const kStart = Symbol('kFSStatWatcherStart')
const kAddRef = Symbol('kFSStatWatcherAddRef')
const kCleanRef = Symbol('kFSStatWatcherCleanRef')
const kCleanAllRefs = Symbol('kFSStatWatcherCleanAllRefs')

/**
 * What `watchFile` returns: Node's `StatWatcher`, an emitter of `'change'` (`curr`, `prev`) and `'stop'`, with `ref`,
 * `unref` and `stop`. Its handle is the poll: `ref` and `unref` count as Node's do (a watcher shared by several
 * `watchFile` calls is held by each), and an unreferenced one does not keep a forked child alive.
 */
export class StatWatcher extends EventEmitter {
  readonly #bigint: boolean
  #poll: Poll | undefined
  readonly #frame = handleFrame('STATWATCHER', this)
  #referenced = true
  #refCount = 1
  #maxRefCount = 1

  constructor (bigint: unknown) {
    super()
    this.#bigint = bigint === true
  }

  /** Node keeps a method of this name that does nothing: the poll starts through `kStart`. */
  start (): void {}

  /** Starts polling `path`, once. A watcher that is not persistent starts unreferenced. */
  [kStart] (path: string, persistent: unknown, interval: unknown): void {
    if (this.#poll !== undefined) return
    validateUint32(interval, 'interval')
    const poll: Poll = { path, interval: (interval as number) || 1, startedAt: Date.now(), busy: 0, lastGood: undefined, timer: undefined, heard: false, unhear: undefined, looking: false, again: false }
    this.#poll = poll
    if (!persistent) this.unref()
    void this.#step(poll)
    void this.#hear(poll)
  }

  /** In a picked folder the browser watches, a change is looked at when it is heard. */
  async #hear (poll: Poll): Promise<void> {
    let target
    try {
      target = pickedTarget(poll.path, 'watch')
    } catch {
      return
    }
    if (target === undefined) return
    const unhear = await hearPickedFile(target, {
      heard: () => { poll.heard = true; this.#look(poll) },
      look: () => { this.#look(poll) },
      lost: () => { poll.heard = false; this.#look(poll) }
    })
    if (this.#poll === poll) poll.unhear = unhear
    else unhear?.()
  }

  /** A stat now, rather than at the end of the interval. */
  #look (poll: Poll): void {
    if (this.#poll !== poll) return
    if (poll.looking) {
      poll.again = true
      return
    }
    clearTimeout(poll.timer as Parameters<typeof clearTimeout>[0])
    void this.#step(poll)
  }

  /** Stops polling, and says so with `'stop'`. A watcher that is not polling does nothing. */
  stop (): void {
    const poll = this.#poll
    if (poll === undefined) return
    this.#poll = undefined
    this.#frame.end()
    poll.unhear?.()
    clearTimeout(poll.timer as Parameters<typeof clearTimeout>[0])
    queueFromEventLoop(() => { this.emit('stop') })
  }

  ref (): this {
    // Node's own guard: `ref` after a `ref` that already reached the maximum counts nothing.
    if (this.#refCount === this.#maxRefCount) return this
    if (this.#poll !== undefined && this.#refCount++ === 0) this.#hold(true)
    return this
  }

  unref (): this {
    if (this.#refCount === 0) return this
    if (this.#poll !== undefined && --this.#refCount === 0) this.#hold(false)
    return this
  }

  /** Another `watchFile` of the same path joins this watcher. */
  [kAddRef] (): void {
    this.#refCount++
    this.#maxRefCount++
  }

  /** One listener of this watcher is gone. */
  [kCleanRef] (): void {
    this.#maxRefCount--
    this.unref()
  }

  /** Every listener of this watcher is gone. */
  [kCleanAllRefs] (): void {
    this.#maxRefCount = 0
    this.#refCount = 0
    if (this.#poll !== undefined) this.#hold(false)
  }

  /** Whether the poll keeps a forked child alive: the timer between two stats is held or let go. */
  #hold (referenced: boolean): void {
    this.#referenced = referenced
    const timer = this.#poll?.timer as Timer | undefined
    if (referenced) timer?.ref?.()
    else timer?.unref?.()
  }

  /** One stat, and what it changes: `uv_fs_poll`'s `poll_cb`. */
  async #step (poll: Poll): Promise<void> {
    poll.looking = true
    poll.startedAt = Date.now()
    let answer: NodeStats | undefined
    let status = 0
    try {
      answer = await doStat(poll.path)
    } catch (error) {
      status = statusOf(error)
    }
    if (this.#poll !== poll) return
    if (answer === undefined) {
      if (poll.busy !== status) {
        this.#report(poll.lastGood, undefined)
        poll.busy = status
      }
    } else {
      if (poll.busy !== 0 && (poll.busy < 0 || poll.lastGood === undefined || !sameStat(poll.lastGood, answer))) this.#report(poll.lastGood, answer)
      poll.lastGood = answer
      poll.busy = 1
    }
    // A listener may have stopped the watcher; the next stat comes an interval after this one began.
    if (this.#poll !== poll) return
    const interval = poll.heard ? Math.max(poll.interval, HEARD_INTERVAL) : poll.interval
    const wait = poll.again ? 0 : interval - ((Date.now() - poll.startedAt) % interval)
    poll.looking = false
    poll.again = false
    poll.timer = setTimeout(() => { void this.#step(poll) }, wait)
    if (!this.#referenced) (poll.timer as Timer).unref?.()
  }

  /** Tells the listeners, as the app's own code run from the event loop. A path that is not there is the zeroed `Stats`. */
  #report (previous: NodeStats | undefined, current: NodeStats | undefined): void {
    const shape = (stats: NodeStats | undefined): NodeStats | NodeBigIntStats => stats === undefined ? zeroedStats(this.#bigint) : statsFor(stats, this.#bigint)
    this.#frame.call(() => { this.emit('change', shape(current), shape(previous)) })
  }
}

/** The watcher of each path, as Node keeps `statWatchers`: one per resolved path, shared by every listener. */
const statWatchers = new Map<string, StatWatcher>()

/** `path.resolve(filename)` against this realm's working directory: the one `process.chdir` set, else the app's root. A Buffer path is Node's own refusal there. */
function resolvedPath (path: PathLike): string {
  if (typeof path !== 'string' && !(path instanceof URL)) throw invalidArgType('paths[0]', 'of type string', path)
  return resolve(workingDirectory(), pathText(path))
}

/**
 * `fs.watchFile(filename[, options], listener)`. The options are Node's: `interval` (5007 ms), `persistent` and
 * `bigint`. A second call for a path joins the watcher already polling it and its options change nothing.
 */
export function watchFile (filename: PathLike, listener: NumberStatListener): StatWatcher
export function watchFile (filename: PathLike, options: (WatchFileOptions & { bigint?: false }) | null | undefined, listener: NumberStatListener): StatWatcher
export function watchFile (filename: PathLike, options: WatchFileOptions & { bigint: true }, listener: BigIntStatListener): StatWatcher
export function watchFile (filename: PathLike, options: WatchFileOptions | null | undefined, listener: StatListener): StatWatcher
export function watchFile (filename: PathLike, optionsOrListener?: unknown, maybeListener?: unknown): StatWatcher {
  const path = resolvedPath(validatedPath(filename))
  let listener = maybeListener
  let given: object | null = null
  if (optionsOrListener === null || typeof optionsOrListener !== 'object') listener = optionsOrListener
  else given = optionsOrListener
  const options = { interval: DEFAULT_INTERVAL, persistent: true, ...given } as WatchFileOptions
  validateFunction(listener, 'listener')
  let watcher = statWatchers.get(path)
  if (watcher === undefined) {
    watcher = new StatWatcher(options.bigint)
    watcher[kStart](path, options.persistent, options.interval)
    statWatchers.set(path, watcher)
  } else {
    watcher[kAddRef]()
  }
  watcher.addListener('change', listener as StatListener)
  return watcher
}

/** `fs.unwatchFile(filename[, listener])`: one listener, or every one, and the poll stops with the last. */
export function unwatchFile (filename: PathLike, listener?: NumberStatListener | BigIntStatListener | StatListener): void {
  const path = resolvedPath(validatedPath(filename))
  const watcher = statWatchers.get(path)
  if (watcher === undefined) return
  if (typeof listener === 'function') {
    const before = watcher.listenerCount('change')
    watcher.removeListener('change', listener)
    if (watcher.listenerCount('change') < before) watcher[kCleanRef]()
  } else {
    watcher.removeAllListeners('change')
    watcher[kCleanAllRefs]()
  }
  if (watcher.listenerCount('change') === 0) {
    watcher.stop()
    statWatchers.delete(path)
  }
}
