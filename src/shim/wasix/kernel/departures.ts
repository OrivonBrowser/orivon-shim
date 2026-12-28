// The threads that were told their process is over and may still be running its code: one that only computes, or waits
// inside its own memory, sees the end late. What it could still write to is let go once they have all left.

import type { Process, Thread } from './types.js'

export class Departures {
  readonly #running = new Map<Thread, Process>()
  readonly #after = new Map<Process, Array<() => void>>()

  /** `thread` was stopped with no call open, so its program may be running. */
  running (thread: Thread): void {
    this.#running.set(thread, thread.process)
  }

  /** Runs `work` now, or once no thread of `process` can still be running. */
  whenStopped (process: Process, work: () => void): void {
    if (![...this.#running.values()].includes(process)) { work(); return }
    const after = this.#after.get(process)
    if (after === undefined) this.#after.set(process, [work])
    else after.push(work)
  }

  /** The family is over and its Workers are ended: nothing waits for a thread's own word any longer. */
  allLeft (): void {
    for (const thread of [...this.#running.keys()]) this.left(thread)
  }

  /** True where something waits for `thread` to have stopped. */
  awaited (thread: Thread): boolean {
    const process = this.#running.get(thread)
    return process !== undefined && this.#after.has(process)
  }

  /** `thread` has left, or its Worker was ended. */
  left (thread: Thread): void {
    const process = this.#running.get(thread)
    if (process === undefined) return
    this.#running.delete(thread)
    if ([...this.#running.values()].includes(process)) return
    const after = this.#after.get(process) ?? []
    this.#after.delete(process)
    for (const work of after) {
      try { work() } catch (error) { console.error('orivon WASIX host: a cleanup failed', error) }
    }
  }
}
