// What makes a thread's `'exit'` come after its last message, as Node's does. Messages cross on the thread's public port
// and the end on the Worker's own control channel, which the platform does not order against each other. So the runtime
// posts an end mark on the public port behind everything the thread posted, says so on its 'exit' message, and the
// `Worker` waits for the mark. A runtime that does neither (the start carries the token; one that does not know it
// ignores it) gets no wait.

const KEY = 'orivon:thread-end'

/** How long the `Worker` waits with nothing arriving for a mark that was announced, before it reports the exit anyway. */
const QUIET_MS = 1000

/** The runtime's half: posts the mark once on `port`, when the thread's port closes or the thread ends. */
export function endMarker (port: MessagePort, token: string | undefined): () => boolean {
  let posted = false
  return () => {
    if (token !== undefined && !posted) {
      port.postMessage({ [KEY]: token })
      posted = true
    }
    return posted
  }
}

/** The public port of a `Worker`, as much of `NodeMessagePort` as the wait uses. */
export interface PublicPort {
  on: (event: 'close', listener: () => void) => unknown
  takeMessage: () => { message: unknown } | undefined
}

export class ThreadEnd {
  readonly token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  /** Set when the runtime says it posted the mark: without it nothing is waited for. */
  announced = false
  #marked = false
  #closed = false
  #finish: (() => void) | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  readonly #port: PublicPort
  readonly #deliver: (message: unknown) => void

  constructor (port: PublicPort, deliver: (message: unknown) => void) {
    this.#port = port
    this.#deliver = deliver
    port.on('close', () => { this.#closed = true; this.#settle() })
  }

  /** What the public port's `'message'` listener calls. */
  receive (message: unknown): void {
    if (this.#isMark(message)) {
      this.#marked = true
      this.#settle()
      return
    }
    if (this.#finish !== undefined) this.#arm()
    this.#deliver(message)
  }

  /** Calls `finish` once every message the thread posted has been delivered, as far as that can be known. */
  wait (finish: () => void): void {
    this.#finish = finish
    if (this.#marked || this.#closed) this.#settle()
    else if (this.announced) this.#arm()
    else this.#afterArrived()
  }

  /**
   * A thread that was terminated announces nothing, and what it had posted may still be queued behind this task. The
   * platform delivers messages in the order they were sent, so one sent here arrives after all of them.
   */
  #afterArrived (): void {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = () => {
      port1.close()
      this.#settle()
    }
    port2.postMessage(null)
  }

  #isMark (message: unknown): boolean {
    return typeof message === 'object' && message !== null && (message as Record<string, unknown>)[KEY] === this.token
  }

  #arm (): void {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => { this.#settle() }, QUIET_MS)
  }

  /** Delivers what has arrived and nobody has read, as Node drains a Worker's port before `'exit'`, then finishes, once. */
  #settle (): void {
    const finish = this.#finish
    if (finish === undefined) return
    this.#finish = undefined
    clearTimeout(this.#timer)
    try {
      for (let next = this.#port.takeMessage(); next !== undefined; next = this.#port.takeMessage()) {
        if (!this.#isMark(next.message)) this.#deliver(next.message)
      }
    } finally {
      finish()
    }
  }
}
