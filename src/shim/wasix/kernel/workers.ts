// The guests' Workers. A Worker takes some 15 ms to load and about 3 MB while it waits, and making it is most of a thread's
// start. So how many wait ready follows what the programs run can need and how many threads run, and a Worker whose thread has
// left is used again: as many as ran at once for a while, and one once no thread has started for some time.

import type { FromGuest, GuestWorker } from '../messages.js'
import type { ModuleInfo } from '../module-info.js'
import { STACK, TabShare, WORKER } from '../tab-share.js'
import { LIMITS } from './limits.js'

const THREADS: ReadonlySet<string> = new Set(['thread-spawn', 'thread_spawn', 'thread_spawn_v2'])

/** Toolkits start several threads at once, and Qt's tests expect five within milliseconds. */
const FOR_THREADS = 5
/** How long after a thread took a Worker those for the next ones are made. */
const WARM_MS = 20
/** How long more Workers than the usual few wait for a thread before half of them go. */
const IDLE_MS = 5000
/** How long no thread starts until one Worker alone is kept ready: a program that has settled has no use for the others. */
const REST_MS = 20_000

/** The Workers to have ready for a program, by what it imports: none, one for the next program, or five for its threads. */
export function sparesFor (info: ModuleInfo): number {
  let spares = 0
  for (const entry of info.imports) {
    if (entry.kind !== 'function') continue
    if (THREADS.has(entry.name)) return FOR_THREADS
    if (entry.name.startsWith('proc_spawn') || entry.name.startsWith('proc_exec') || entry.name === 'proc_fork') spares = 1
  }
  return spares
}

export class WorkerPool {
  readonly #create: () => GuestWorker
  readonly #idle: GuestWorker[] = []
  readonly #all = new Set<GuestWorker>()
  /** How many stacks of the page's count each Worker holds, which it writes there itself. */
  readonly #stacks = new Map<GuestWorker, Int32Array>()
  #closed = false
  /** How many are kept ready while threads start; it only rises. */
  #wanted = 0
  /** The Worker made ahead that has not said it is ready: the next one is made after it. */
  #loading: GuestWorker | undefined
  #next: ReturnType<typeof setTimeout> | undefined
  /** Set from when fewer than a few less than `#wanted` wait until that many do again. */
  #filling = false
  /** Those that run a thread beside a program's first: a program that has many starts more, where many programs do not. */
  readonly #threads = new Set<GuestWorker>()
  /** The most of them at once since the idle ones were last looked through. */
  #most = 0
  #warming: ReturnType<typeof setTimeout> | undefined
  #trim: ReturnType<typeof setTimeout> | undefined
  /** What `#trim` waits for is that no thread starts. */
  #resting = false

  readonly #dropped: (worker: GuestWorker) => void
  /** The page's count, which each Worker is in from when it is made until it is gone. */
  share = new TabShare()

  constructor (create: () => GuestWorker, dropped: (worker: GuestWorker) => void = () => {}, share?: TabShare) {
    this.#create = create
    this.#dropped = dropped
    if (share !== undefined) this.share = share
    // For the first program, while it is compiled. Where the page is full, its start says so.
    try { this.#idle.push(this.#make()) } catch (error) { if (!this.share.bounded) throw error }
  }

  #make (): GuestWorker {
    if (!this.share.take(WORKER)) throw new RangeError('this page has no room for another thread')
    let worker: GuestWorker
    try {
      worker = this.#create()
    } catch (error) {
      this.share.give(WORKER, 1, false)
      throw error
    }
    this.#all.add(worker)
    this.#stacks.set(worker, new Int32Array(new SharedArrayBuffer(4)))
    // A Worker that fails while it waits would take the next thread's `run` and say nothing: it is dropped instead.
    worker.onerror = (event) => { event.preventDefault?.(); this.drop(worker) }
    return worker
  }

  /** Has `count` Workers waiting from now on. */
  want (count: number): void {
    const wanted = Math.min(count, LIMITS.idleWorkers)
    if (wanted > this.#wanted) { this.#wanted = wanted; this.#filling = true }
    this.#refill()
  }

  /** Makes one in a later task, when what asked for a Worker has been answered. */
  #refill (): void {
    // A thread started and joined over and over gets its own Worker back, so a place or two short makes none.
    if (this.#idle.length < Math.max(1, this.#wanted - 2)) this.#filling = true
    if (this.#idle.length >= this.#wanted) this.#filling = false
    if (this.#closed || !this.#filling || this.#next !== undefined || this.#loading !== undefined) return
    this.#next = setTimeout(() => {
      this.#next = undefined
      if (this.#closed || this.#idle.length >= this.#wanted) return
      const worker = this.#ahead()
      if (worker === undefined) return
      this.#loading = worker
      worker.onmessage = ({ data }) => {
        if (data.type !== 'ready' || this.#loading !== worker) return
        this.#loading = undefined
        this.#refill()
      }
      worker.onerror = (event) => {
        event.preventDefault?.()
        // One that cannot load would be followed by another for ever.
        this.#wanted = 0
        this.drop(worker)
      }
    }, 0)
  }

  /** One more that waits, behind the others: the next thread takes the last, which has run one, or was made first and has its script by now. */
  #ahead (): GuestWorker | undefined {
    let worker: GuestWorker
    // Where none can be had, the thread that needs one says so.
    try { worker = this.#make() } catch { return undefined }
    this.#idle.unshift(worker)
    this.#trimLater()
    return worker
  }

  /** What a program with many threads needs beyond `#wanted`: threads that start all at once do not wait for one Worker to load after another. */
  #warm (): void {
    if (this.#closed) return
    // One more for every four that run: a program with two or three threads is as likely to be done with starting them.
    const ahead = Math.min(LIMITS.workersAhead, 1 + (this.#threads.size >> 2))
    while (this.#idle.length < ahead) if (this.#ahead() === undefined) return
  }

  /** Once those that start now have had the processor: many at once are slowed by the Workers of the next ones. */
  #warmSoon (): void {
    if (this.#warming !== undefined || this.#closed) return
    this.#warming = setTimeout(() => { this.#warming = undefined; this.#warm() }, WARM_MS)
  }

  /** The quiet, where it is waited for, begins again. */
  #wake (): void {
    if (!this.#resting) return
    clearTimeout(this.#trim)
    this.#trim = undefined
    this.#resting = false
  }

  /** Drops half of what waits beyond the few that are always kept, again and again until they are left. */
  #trimLater (): void {
    const resting = this.#idle.length <= LIMITS.idleWorkers
    // More threads have left since it began to wait for the quiet.
    if (this.#resting && !resting) this.#wake()
    if (this.#trim !== undefined || this.#idle.length <= 1) return
    this.#resting = resting
    this.#trim = setTimeout(() => {
      this.#trim = undefined
      this.#resting = false
      if (resting) {
        // The first has run no thread, or the longest ago: the others may still hold what theirs left.
        for (const worker of this.#idle.slice(1)) this.drop(worker)
        return
      }
      this.#most = this.#threads.size
      const keep = Math.max(LIMITS.idleWorkers, this.#idle.length >> 1)
      for (const worker of this.#idle.slice(0, this.#idle.length - keep)) this.drop(worker)
      this.#trimLater()
    }, resting ? REST_MS : IDLE_MS)
    // Node keeps a process for a timer, and this one is not the program's.
    ;(this.#trim as { unref?: () => void }).unref?.()
  }

  /** Where a Worker of the pool writes how many stacks it holds. */
  stacksOf (worker: GuestWorker): SharedArrayBuffer | undefined {
    return this.#stacks.get(worker)?.buffer as SharedArrayBuffer | undefined
  }

  /** `beside` says that it is for a thread beside a program's first. */
  take (onmessage: (message: FromGuest) => void, onerror: (message: string) => void, beside = false): GuestWorker {
    const worker = this.#idle.pop() ?? this.#make()
    if (worker === this.#loading) this.#loading = undefined
    worker.onmessage = (event) => { onmessage(event.data) }
    worker.onerror = (event) => { event.preventDefault?.(); onerror(event.message ?? 'the Worker failed') }
    this.#refill()
    this.#wake()
    if (beside) {
      this.#threads.add(worker)
      this.#most = Math.max(this.#most, this.#threads.size)
      this.#warmSoon()
    }
    return worker
  }

  /** A Worker whose thread has left it; `unused` where the thread was over before it began. */
  give (worker: GuestWorker, unused = false): void {
    worker.onmessage = null
    worker.onerror = (event) => { event.preventDefault?.(); this.drop(worker) }
    if (this.#closed) { this.drop(worker); return }
    // One that ran a whole program holds its memory until it is collected, and a page may hold some hundred of them.
    const keep = this.#threads.delete(worker) ? Math.max(LIMITS.idleWorkers, Math.min(LIMITS.idleWorkersAfterMany, this.#most + LIMITS.workersAhead)) : LIMITS.idleWorkers
    // A Worker's first thread takes tens of milliseconds longer than its next ones: the next thread gets one that has run.
    if (unused) this.#idle.unshift(worker)
    else this.#idle.push(worker)
    // One that has run a program stays, and the one waiting longest goes.
    if (this.#idle.length > keep) this.drop(this.#idle[0] as GuestWorker)
    this.#trimLater()
  }

  drop (worker: GuestWorker): void {
    worker.onmessage = null
    worker.onerror = null
    this.#all.delete(worker)
    this.#threads.delete(worker)
    this.#dropped(worker)
    const stacks = this.#stacks.get(worker)
    this.#stacks.delete(worker)
    const at = this.#idle.indexOf(worker)
    if (at !== -1) this.#idle.splice(at, 1)
    if (worker === this.#loading) this.#loading = undefined
    worker.terminate()
    if (stacks === undefined) return
    const gone = (): void => {
      this.share.give(WORKER)
      this.share.give(STACK, Atomics.load(stacks, 0))
    }
    if (worker.ended === undefined) { gone(); return }
    this.share.ending(1)
    void worker.ended.then(() => { gone(); this.share.ending(-1) })
  }

  close (): void {
    this.#closed = true
    clearTimeout(this.#next)
    clearTimeout(this.#trim)
    clearTimeout(this.#warming)
    for (const worker of [...this.#all]) this.drop(worker)
  }
}
