// The callbacks one read of the socket produces, delivered one to a turn of the loop. Node calls each through
// MakeCallback, which runs the ticks and the microtasks before the next: code that awaits one event at a time sees all
// of them. A page cannot run its microtasks inside a call, so the next callback waits for the next task.

import { setImmediate } from '../polyfills/timers.js'

export class Turns {
  private queue: Array<(() => void) | undefined> = []
  private head = 0
  private scheduled = false

  /** `enter` runs one queued callback; `drained` runs once a turn finds nothing left to deliver. */
  constructor (private readonly enter: (event: () => void) => void, private readonly drained: () => void) {}

  /** True from a delivery until the loop has turned and nothing was left behind it. */
  get active (): boolean { return this.scheduled }

  /** True while callbacks wait. */
  get pending (): boolean { return this.head < this.queue.length }

  /** Runs `event` at once when nothing was delivered in this turn, and queues it otherwise. */
  deliver (event: () => void): void {
    if (this.scheduled) {
      this.queue.push(event)
      return
    }
    this.schedule()
    event()
  }

  /** Delivers everything that waits, now: for a socket that is going away. */
  flush (): void {
    while (this.pending) this.enter(this.take())
  }

  /** Drops everything that waits. */
  clear (): void {
    this.queue = []
    this.head = 0
  }

  private take (): () => void {
    const event = this.queue[this.head]!
    this.queue[this.head++] = undefined
    if (!this.pending) this.clear()
    return event
  }

  private schedule (): void {
    this.scheduled = true
    setImmediate(this.turn)
  }

  private readonly turn = (): void => {
    if (!this.pending) {
      this.scheduled = false
      this.drained()
      return
    }
    const event = this.take()
    this.schedule()
    this.enter(event)
  }
}
