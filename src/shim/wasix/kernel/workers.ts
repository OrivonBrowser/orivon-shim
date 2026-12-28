// The guests' Workers. Starting one takes longer than a call and most of a thread's start, so one waits ready, a few where
// many threads run, and a Worker whose thread has left is used again. How many are kept follows how many ran at once, and
// falls back after a while without a start: each holds some megabytes.

import type { FromGuest, GuestWorker } from '../messages.js'
import { LIMITS } from './limits.js'

/** How long after a thread took a Worker the next is made. */
const WARM_MS = 20
/** How long more Workers than the usual few wait for a thread before half of them go. */
const IDLE_MS = 5000
/** How long no thread starts until one Worker alone is kept ready: a program that has settled has no use for the others. */
const REST_MS = 20_000

export class WorkerPool {
  readonly #create: () => GuestWorker
  readonly #idle: GuestWorker[] = []
  readonly #all = new Set<GuestWorker>()
  #closed = false
  /** Those that run a thread beside a program's first: a program that has many starts more, where many programs do not. */
  readonly #threads = new Set<GuestWorker>()
  /** The most of them at once since the idle ones were last looked through. */
  #most = 0
  #warming: ReturnType<typeof setTimeout> | undefined
  #trim: ReturnType<typeof setTimeout> | undefined
  /** What `#trim` waits for is that no thread starts. */
  #resting = false

  readonly #dropped: (worker: GuestWorker) => void

  constructor (create: () => GuestWorker, dropped: (worker: GuestWorker) => void = () => {}) {
    this.#create = create
    this.#dropped = dropped
    this.#warm()
  }

  #make (): GuestWorker {
    const worker = this.#create()
    this.#all.add(worker)
    // A Worker that fails while it waits would take the next thread's `run` and say nothing: it is dropped instead.
    worker.onerror = (event) => { event.preventDefault?.(); this.drop(worker) }
    return worker
  }

  #warm (): void {
    if (this.#closed) return
    // One more for every four that run: a program with two or three threads is as likely to be done with starting them.
    const ahead = Math.min(LIMITS.workersAhead, 1 + (this.#threads.size >> 2))
    // Before the others: the next thread takes the last, which has run one, or was made first and has its script by now.
    while (this.#idle.length < ahead) this.#idle.unshift(this.#make())
    this.#trimLater()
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

  /** `beside` says that it is for a thread beside a program's first. */
  take (onmessage: (message: FromGuest) => void, onerror: (message: string) => void, beside = false): GuestWorker {
    const worker = this.#idle.pop() ?? this.#make()
    worker.onmessage = (event) => { onmessage(event.data) }
    worker.onerror = (event) => { event.preventDefault?.(); onerror(event.message ?? 'the Worker failed') }
    if (beside) this.#threads.add(worker)
    this.#most = Math.max(this.#most, this.#threads.size)
    this.#wake()
    this.#warmSoon()
    return worker
  }

  /** A Worker whose thread has left it. */
  give (worker: GuestWorker): void {
    worker.onmessage = null
    worker.onerror = (event) => { event.preventDefault?.(); this.drop(worker) }
    // One that ran a whole program holds its memory until it is collected, and a page may hold some hundred of them.
    const keep = this.#threads.delete(worker) ? Math.max(LIMITS.idleWorkers, Math.min(LIMITS.idleWorkersAfterMany, this.#most + LIMITS.workersAhead)) : LIMITS.idleWorkers
    if (this.#closed || this.#idle.length >= keep) { this.drop(worker); return }
    this.#idle.push(worker)
    this.#trimLater()
  }

  drop (worker: GuestWorker): void {
    worker.onmessage = null
    worker.onerror = null
    this.#all.delete(worker)
    this.#threads.delete(worker)
    this.#dropped(worker)
    const at = this.#idle.indexOf(worker)
    if (at !== -1) this.#idle.splice(at, 1)
    worker.terminate()
  }

  close (): void {
    this.#closed = true
    clearTimeout(this.#trim)
    clearTimeout(this.#warming)
    for (const worker of [...this.#all]) this.drop(worker)
  }
}
