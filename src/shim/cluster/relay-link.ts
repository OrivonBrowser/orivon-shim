// One relayed connection between the primary and a worker: a channel of the app (../origin-channel.ts) both ends open by
// name (a `MessagePort` cannot travel the fork's IPC channel), carrying frames that never leave the origin. The name is
// random (relay.ts) and reaches the worker only over the fork's IPC channel, because every context of the origin that
// opens the same name hears every frame. Either end sends bytes only while the other has room, and the other says so as it takes
// them, so a slow reader slows its writer instead of filling memory. Order is the channel's: frames of one sender arrive
// in the order sent.

import { originChannel, type OriginChannel } from '../origin-channel.js'
import { linger, type Linger } from './linger.js'

/** Bytes either end may have sent and the other not yet taken. */
export const RELAY_WINDOW = 256 * 1024

/** The largest piece of data one frame carries. */
const FRAME_BYTES = 64 * 1024

/**
 * Random text no other context of the origin can guess or repeat: every same-name channel of the origin hears
 * every frame, so a name two realms could make, or a context could guess, would carry one connection's bytes into
 * another or let it read them.
 */
export function randomName (): string {
  const random = globalThis.crypto
  if (typeof random.randomUUID === 'function') return random.randomUUID()
  // `randomUUID` is a secure context's: the bytes `getRandomValues` gives anywhere are as good.
  return Array.from(random.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

type Frame =
  | { readonly t: 'o' }
  | { readonly t: 'd', readonly b: Uint8Array }
  | { readonly t: 'a', readonly n: number }
  | { readonly t: 'e' }
  | { readonly t: 'x', readonly r: boolean }

export interface LinkEvents {
  /** The worker's end is listening: bytes may flow. */
  open (): void
  data (bytes: Uint8Array): void
  /** The other end will send no more. */
  end (): void
  /** The other end closed, or reset the connection. */
  close (reset: boolean): void
  /** The other end's process, a page's or a child's, is over without a word: the link is closed. */
  away? (): void
}

export class RelayLink {
  readonly #channel: OriginChannel<Frame>
  readonly #events: LinkEvents
  readonly #waiting: Array<() => void> = []
  #credit = RELAY_WINDOW
  #closed = false
  /** Settles once every `send` so far has posted its bytes or given up; undefined while none is under way. */
  #sending: Promise<void> | undefined
  #lingering: Linger | undefined

  constructor (name: string, events: LinkEvents) {
    this.#events = events
    this.#channel = originChannel<Frame>(name, 'pair')
    this.#channel.onmessage = ({ data }) => { this.#receive(data) }
    this.#channel.onaway = () => {
      if (this.#closed || events.away === undefined) return
      this.#dispose()
      events.away()
    }
  }

  get closed (): boolean { return this.#closed }

  /** The worker's end tells the primary's it is listening. */
  hello (): void { this.#post({ t: 'o' }) }

  /** Sends `bytes` as the other end makes room; rejects once the link is closed. */
  async send (bytes: Uint8Array): Promise<void> {
    const before = this.#sending
    const sent = before === undefined ? this.#pieces(bytes) : before.then(async () => { await this.#pieces(bytes) })
    const settled: Promise<void> = sent.catch(() => {}).then(() => { if (this.#sending === settled) this.#sending = undefined })
    this.#sending = settled
    await sent
  }

  async #pieces (bytes: Uint8Array): Promise<void> {
    for (let at = 0; at < bytes.length;) {
      while (this.#credit <= 0) {
        if (this.#closed) throw new Error('relay link closed')
        await new Promise<void>((resolve) => { this.#waiting.push(resolve) })
      }
      if (this.#closed) throw new Error('relay link closed')
      const size = Math.min(this.#credit, bytes.length - at, FRAME_BYTES)
      this.#credit -= size
      this.#post({ t: 'd', b: bytes.slice(at, at + size) })
      at += size
    }
  }

  /** Resolves once the other end has taken everything sent, or the link is closed. */
  async taken (): Promise<void> {
    while (!this.#closed && this.#credit < RELAY_WINDOW) await new Promise<void>((resolve) => { this.#waiting.push(resolve) })
  }

  /** Tells the other end this one took `count` bytes. */
  ack (count: number): void { this.#post({ t: 'a', n: count }) }

  /** This end will send no more: said behind the bytes still waiting for room, as a FIN goes behind what was written. */
  end (): void { this.#behindSent(() => { this.#post({ t: 'e' }) }) }

  /**
   * A reset leaves at once and gives up what waits; a close without one goes behind it, and becomes a reset where the
   * other end takes none of it for `LINGER_IDLE_MS`. `done` runs once it has left.
   */
  close (reset: boolean, done: () => void = () => {}, lingers = false): void {
    let left = false
    const leave = (hard: boolean): void => {
      if (left) return
      left = true
      this.#lingering?.stop()
      if (!this.#closed) {
        this.#post({ t: 'x', r: hard })
        this.#dispose()
      }
      done()
    }
    if (reset) { leave(true); return }
    this.#behindSent(() => { leave(false) })
    if (lingers && !left && !this.#closed) this.#lingering = linger(() => { leave(true) })
  }

  #behindSent (what: () => void): void {
    if (this.#sending === undefined) what()
    else void this.#sending.then(what)
  }

  #post (frame: Frame): void {
    if (!this.#closed) this.#channel.postMessage(frame)
  }

  #dispose (): void {
    this.#closed = true
    this.#lingering?.stop()
    for (const resolve of this.#waiting.splice(0)) resolve()
    // Frames already posted are delivered after the sender closes; the delay keeps the close behind the last one.
    setTimeout(() => { this.#channel.close() }, 0)
  }

  #receive (frame: Frame): void {
    if (this.#closed) return
    if (frame.t === 'o') this.#events.open()
    else if (frame.t === 'd') this.#events.data(frame.b)
    else if (frame.t === 'a') {
      this.#credit += frame.n
      this.#lingering?.moved()
      for (const resolve of this.#waiting.splice(0)) resolve()
    } else if (frame.t === 'e') this.#events.end()
    else {
      this.#dispose()
      this.#events.close(frame.r)
    }
  }
}
