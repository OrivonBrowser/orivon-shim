// The two ends of a connection between two sockets of one family, which never leaves the kernel. What one end is given
// is in the other's input at once, as on Linux's loopback, so a program finds the end, the reset and the room of its
// peer when Linux would tell it of them. Each end stands where a socket of orivon.net stands otherwise: in the queue of
// a listener until it is accepted, then under a socket, which asks it what it asks a Connection (./connection.ts).

import { formatAddress } from '../../../wasi-p2/addresses.js'
import { STALL_MS } from '../../../wasi-p2/release.js'
import type { Budget } from '../budget.js'
import { ByteQueue } from '../bytes.js'
import { Changes } from '../changes.js'
import type { Endpoint } from './address.js'
import type { ConnectionLimits } from './connection.js'
import { E } from './errnos.js'

export class LinkEnd {
  #peer: LinkEnd | undefined
  /** Set once a socket holds this end: until then what the peer writes stays with the peer. */
  #limits: ConnectionLimits | undefined
  readonly #input = new ByteQueue()
  /** Accepted from the program, and not yet in the peer's input for want of room there. */
  readonly #output = new ByteQueue()
  /** The peer's end has come, behind everything it wrote. */
  #finished = false
  #finSent = false
  #readShut = false
  #writeShut = false
  #closed = false
  #broken = false
  /** What waits for the last of the output to go. */
  #gone: (() => void) | undefined
  /** When the peer last took something. */
  #progress = 0
  /** The errno the next send, or `SO_ERROR`, reports once. */
  error = 0

  readonly remoteAddress: string
  readonly remotePort: number
  readonly localAddress: string
  readonly localPort: number

  private constructor (local: Endpoint, remote: Endpoint) {
    this.remoteAddress = formatAddress(remote.address)
    this.remotePort = remote.port
    this.localAddress = formatAddress(local.address)
    this.localPort = local.port
  }

  static pair (client: Endpoint, server: Endpoint): readonly [LinkEnd, LinkEnd] {
    const one = new LinkEnd(client, server)
    const other = new LinkEnd(server, client)
    one.#peer = other
    other.#peer = one
    return [one, other]
  }

  /** A socket takes this end up, and what the peer wrote before arrives. */
  attach (limits: ConnectionLimits): this {
    this.#limits = limits
    this.#other.#carry()
    return this
  }

  get #other (): LinkEnd { return this.#peer as LinkEnd }

  get handle (): this { return this }
  async setNoDelay (): Promise<void> {}
  async setKeepAlive (): Promise<void> {}

  get available (): number { return this.#input.length }
  get unsent (): number { return this.#output.length }
  get finished (): boolean { return this.#finished }
  get ended (): boolean { return this.#finished || this.#readShut || this.#broken }
  get readShut (): boolean { return this.#readShut }
  get writeShut (): boolean { return this.#writeShut || this.#broken }
  get broken (): boolean { return this.#broken }
  /** No connection any more: it was reset, or both ends have come where they were sent to. */
  get over (): boolean { return this.#broken || (this.#finSent && this.#finished) }

  get room (): number {
    const limits = this.#limits
    if (limits === undefined) return 0
    const held = this.#output.length
    return Math.max(0, Math.min(limits.send() - held, limits.budget.roomFor(held)))
  }

  /** What the peer may put into this end's input now. */
  get #space (): number {
    const limits = this.#limits
    if (limits === undefined) return 0
    const held = this.#input.length
    return held >= limits.receive() || limits.budget.roomFor(held) <= 0 ? 0 : limits.receive() - held
  }

  /** Takes as much of `data` as there is room for, or all of it, and answers how much that was. */
  write (data: Uint8Array, whole = false): number {
    const size = whole ? data.length : Math.min(data.length, this.room)
    if (size === 0) return 0
    const peer = this.#other
    if (peer.#refuses) { this.#cut(); return size }
    this.#limits?.budget.take(size)
    const direct = this.#output.length > 0 || peer.#closed ? 0 : Math.min(size, peer.#space)
    if (direct > 0) peer.#input.push(data.subarray(0, direct))
    if (direct < size) {
      this.#output.push(data.subarray(direct, size))
      this.#carry()
    }
    if (direct > 0) peer.#limits?.onInput()
    return size
  }

  take (max: number, peek: boolean): Uint8Array {
    const out = this.#input.take(max, peek)
    if (!peek && out.length > 0) {
      this.#limits?.budget.give(out.length)
      this.#other.#carry()
    }
    return out
  }

  /** Moves what the peer has room for into its input, then the end behind it, and tells both what changed. */
  #carry (): void {
    const peer = this.#other
    if (this.#broken) return
    const wasFull = this.room === 0
    let moved = 0
    while (this.#output.length > 0) {
      // Nobody is there to read any more, which the peer's system answers with a reset.
      if (peer.#closed) { void peer.reset(); return }
      const piece = this.#output.take(peer.#space)
      if (piece.length === 0) break
      if (peer.#refuses) { this.#limits?.budget.give(piece.length); this.#cut(); return }
      moved += piece.length
      // The bytes stay in the family's budget, now as the peer's.
      peer.#input.push(piece)
    }
    const last = this.#writeShut && !this.#finSent && this.#output.length === 0
    if (last) {
      this.#finSent = true
      peer.#finished = true
    }
    if (moved > 0) this.#progress = performance.now()
    if (this.#output.length === 0) this.#gone?.()
    if (moved > 0 || last) peer.#limits?.onInput()
    if (moved > 0 && wasFull) this.#limits?.onRoom()
  }

  #dropInput (): void {
    this.#limits?.budget.give(this.#input.length)
    this.#input.clear()
  }

  #dropOutput (): void {
    this.#limits?.budget.give(this.#output.length)
    this.#output.clear()
    this.#gone?.()
  }

  /** A reset has come from the peer: what arrived before it can still be read. */
  #hit (): void {
    if (this.#broken) return
    this.#broken = true
    this.#dropOutput()
    // As Linux: a peer that had ended its side before leaves a broken pipe, and where both sides had ended there is nothing to say.
    this.error = (this.#finished ? this.#writeShut ? 0 : E.PIPE : E.CONNRESET) as number
    this.#limits?.onInput()
    this.#limits?.onRoom()
  }

  /** Whether what comes for this end resets the connection, as Linux has it once both its sides are shut: nobody will read it. */
  get #refuses (): boolean { return this.#readShut && this.#finSent && !this.#closed && !this.#broken }

  /** Both sides hear of a reset, and what was on its way is gone. */
  #cut (): void {
    this.#other.#hit()
    this.#hit()
  }

  /** Ends the connection at once, whatever is under way. */
  async reset (): Promise<void> {
    this.#closed = true
    this.#dropInput()
    if (this.#broken) return
    this.#broken = true
    this.#dropOutput()
    this.#other.#hit()
  }

  /** What still arrives waits to be read, as on Linux. */
  shutRead (): void {
    this.#readShut = true
    this.#limits?.onInput()
  }

  shutWrite (): void {
    if (this.#writeShut) return
    this.#writeShut = true
    this.#carry()
    this.#limits?.onRoom()
  }

  /**
   * Gives the end back, at once for the program. Unread input, or a linger of zero, resets the peer; otherwise what was
   * written goes out first, and the promise settles once it has gone, or the peer took nothing for as long as a real one is given.
   */
  async close (reset = false): Promise<void> {
    if (this.#closed) return
    const unread = this.#input.length > 0
    this.#closed = true
    this.#dropInput()
    this.#readShut = true
    // Once both sides have ended there is no connection to reset, and the peer hears nothing.
    if ((reset || unread) && !this.over) { await this.reset(); return }
    this.#writeShut = true
    this.#carry()
    // What the peer still held for this end finds nobody.
    this.#other.#carry()
    if (this.#output.length === 0) return
    this.#progress = performance.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    await new Promise<void>((resolve) => {
      this.#gone = resolve
      const look = (): void => {
        const left = this.#progress + STALL_MS - performance.now()
        if (left <= 0) resolve()
        else timer = setTimeout(look, left)
      }
      look()
    })
    clearTimeout(timer)
    this.#gone = undefined
    if (this.#output.length > 0) await this.reset()
  }
}

/** The most a service of the kernel holds each way. */
const SERVICE_BYTES = 65_536

/** An end as the two streams of a socket of orivon.net, for a service of the kernel's own that answers on it. */
export function streamsOf (end: LinkEnd, budget: Budget): { readonly readable: ReadableStream<Uint8Array>, readonly writable: WritableStream<Uint8Array> } {
  const changed = new Changes()
  end.attach({ receive: () => SERVICE_BYTES, send: () => SERVICE_BYTES, budget, onInput: () => { changed.changed() }, onRoom: () => { changed.changed() } })
  const until = async (ready: () => boolean): Promise<void> => {
    if (ready()) return
    await new Promise<void>((resolve) => {
      const stop = changed.onChange(() => { if (ready()) { stop(); resolve() } })
    })
  }
  let over = 0
  const half = (): void => { if (++over === 2) void end.close() }
  const readable = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      await until(() => end.available > 0 || end.ended)
      if (end.available > 0) controller.enqueue(end.take(SERVICE_BYTES, false))
      else { controller.close(); half() }
    },
    cancel: half
  }, { highWaterMark: 0 })
  const writable = new WritableStream<Uint8Array>({
    write: async (data) => {
      for (let at = 0; at < data.length;) {
        await until(() => end.room > 0 || end.writeShut)
        if (end.writeShut) throw Object.assign(new Error('reset'), { code: 'reset' })
        at += end.write(data.subarray(at))
      }
    },
    close: () => { end.shutWrite(); half() },
    abort: () => { void end.reset() }
  })
  return { readable, writable }
}
