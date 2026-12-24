// The guests' Workers. Starting one takes longer than a call, so one waits ready and a Worker whose thread has left is
// used again.

import type { FromGuest, GuestWorker } from '../messages.js'
import { LIMITS } from './limits.js'

export class WorkerPool {
  readonly #create: () => GuestWorker
  readonly #idle: GuestWorker[] = []
  readonly #all = new Set<GuestWorker>()
  #closed = false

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
    if (!this.#closed && this.#idle.length === 0) this.#idle.push(this.#make())
  }

  take (onmessage: (message: FromGuest) => void, onerror: (message: string) => void): GuestWorker {
    const worker = this.#idle.pop() ?? this.#make()
    worker.onmessage = (event) => { onmessage(event.data) }
    worker.onerror = (event) => { event.preventDefault?.(); onerror(event.message ?? 'the Worker failed') }
    this.#warm()
    return worker
  }

  /** A Worker whose thread has left it. */
  give (worker: GuestWorker): void {
    worker.onmessage = null
    worker.onerror = (event) => { event.preventDefault?.(); this.drop(worker) }
    if (this.#closed || this.#idle.length >= LIMITS.idleWorkers) { this.drop(worker); return }
    this.#idle.push(worker)
  }

  drop (worker: GuestWorker): void {
    worker.onmessage = null
    worker.onerror = null
    this.#all.delete(worker)
    this.#dropped(worker)
    const at = this.#idle.indexOf(worker)
    if (at !== -1) this.#idle.splice(at, 1)
    worker.terminate()
  }

  close (): void {
    this.#closed = true
    for (const worker of [...this.#all]) this.drop(worker)
  }
}
