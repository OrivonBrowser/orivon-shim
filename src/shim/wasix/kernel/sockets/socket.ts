// What every socket the kernel makes is: an open file with readiness, options and one pending error, and the calls a
// TCP or a UDP socket answers. A call a socket cannot make fails as POSIX says for that kind of socket.

import { writeInPieces } from '../pieces.js'
import type { Filestat } from '../../../wasi/memory.js'
import type { Call, OpenFile, Readiness } from '../types.js'
import type { Endpoint, Family } from './address.js'
import { anyAddress } from './address.js'
import { fail } from './errnos.js'
import type { FamilyNet } from './family.js'
import { Option, SocketOptions } from './options.js'

/** preview1's filetypes of a socket. */
export const SOCKET_DGRAM = 5
export const SOCKET_STREAM = 6
/** preview1's fdflags: a call on this open file never waits. */
export const NONBLOCK = 4

const ALL_RIGHTS = (1n << 40n) - 1n

export interface ReceiveFlags {
  readonly peek?: boolean
  readonly waitAll?: boolean
  readonly dontWait?: boolean
  /** A truncated datagram reports its own length. */
  readonly trueLength?: boolean
}

export interface Received {
  readonly data: Uint8Array
  readonly from?: Endpoint | undefined
  readonly truncated?: boolean
  /** The datagram's own length, where `data` is only the front of it. */
  readonly length?: number
}

export interface SendFlags {
  readonly dontWait?: boolean
  readonly to?: Endpoint | undefined
  /** Takes all of it past the send buffer's bound, for bytes that cannot be given back; a stream only. */
  readonly whole?: boolean
}

/** What one wait is for: whether it may wait, how long, and what a wait that runs out reports. */
export interface WaitFor {
  readonly dontWait?: boolean | undefined
  readonly timeoutMs?: number | undefined
}

export abstract class Socket implements OpenFile {
  readonly kind = 'socket'
  abstract readonly filetype: number
  flags = 0
  readonly rights = { base: ALL_RIGHTS, inheriting: ALL_RIGHTS }
  protected inputEdge = 0
  protected outputEdge = 0
  /** An errno the next call that can report one gives once, and `SO_ERROR` reads. */
  protected pending = 0
  protected released = false
  readonly #listeners = new Set<() => void>()

  constructor (protected readonly net: FamilyNet, readonly family: Family | 'unix', readonly options: SocketOptions = new SocketOptions()) {}

  onChange (listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  protected notify (): void {
    for (const listener of [...this.#listeners]) listener()
  }

  protected newInput (): void {
    this.inputEdge++
    this.notify()
  }

  protected newRoom (): void {
    this.outputEdge++
    this.notify()
  }

  protected takeError (): number {
    const error = this.pending
    this.pending = 0
    return error
  }

  /** Waits for `check` to answer, asking first; a signal, or a timeout, ends it. */
  protected async waitFor<T> (call: Call, check: () => T | undefined, { dontWait, timeoutMs }: WaitFor = {}, timedOut: 'AGAIN' | 'TIMEDOUT' = 'AGAIN'): Promise<T> {
    const first = check()
    if (first !== undefined) return first
    if (dontWait === true || (this.flags & NONBLOCK) !== 0) fail('AGAIN')
    const found = await call.wait([this], () => {
      if (this.released) fail('BADF')
      return check()
    }, timeoutMs === undefined ? {} : { until: performance.now() + timeoutMs })
    return found ?? fail(timedOut)
  }

  abstract readiness (): Readiness
  abstract recv (call: Call, max: number, flags: ReceiveFlags): Promise<Received>
  abstract send (call: Call, data: Uint8Array, flags: SendFlags): Promise<number>
  abstract bind (call: Call, at: Endpoint): Promise<void>
  abstract connect (call: Call, to: Endpoint): Promise<void>
  abstract release (): void | Promise<void>

  /** Waits until a send would take something, and answers how much. */
  async writableRoom (_call: Call): Promise<number> { return Number.MAX_SAFE_INTEGER }
  async listen (_call: Call, _backlog: number): Promise<void> { fail('NOTSUP') }
  async accept (_call: Call, _dontWait?: boolean): Promise<{ readonly file: Socket, readonly peer: Endpoint }> { return fail('NOTSUP') }
  shutdown (_read: boolean, _write: boolean): void { fail('NOTCONN') }
  localEndpoint (): Endpoint { return { address: anyAddress(this.family === 6 ? 6 : 4), port: 0 } }
  peerEndpoint (): Endpoint { return fail('NOTCONN') }
  /** `__wasi_sock_status`: opening, opened, closed or failed. */
  abstract status (): number

  async read (call: Call, max: number): Promise<Uint8Array> {
    return (await this.recv(call, max, {})).data
  }

  async write (call: Call, data: Uint8Array): Promise<number> {
    return await this.send(call, data, {})
  }

  /** A datagram is one whole message; only a stream may be taken in parts. */
  async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    if (this.filetype !== SOCKET_STREAM) return await this.write(call, slice(0, length))
    return await writeInPieces(length, slice, async (piece) => await this.write(call, piece))
  }

  async stat (_call: Call): Promise<Filestat> {
    return { ino: 0n, filetype: this.filetype, size: 0n, mtimNs: 0n }
  }

  /** The option a program reads that is state rather than a setting. */
  isListening (): boolean { return false }

  flagValue (option: number): boolean {
    return option === Option.LISTENING ? this.isListening() : this.options.flag(option)
  }

  sizeValue (option: number): bigint {
    if (option === Option.LAST_ERROR) return BigInt(this.takeError())
    if (option === Option.TYPE) return BigInt(this.filetype === SOCKET_STREAM ? 1 : 2)
    if (option === Option.PROTO) return BigInt(this.filetype === SOCKET_STREAM ? 6 : 17)
    return this.options.sizes.get(option) ?? fail('NOPROTOOPT')
  }

  /** Hook for an option the live socket underneath takes: no-delay and keep-alive. */
  setFlag (option: number, on: boolean): void {
    this.options.setFlag(option, on)
  }

  protected errorIfReleased (): void {
    if (this.released) fail('BADF')
  }
}

export const STATUS = { OPENING: 0, OPENED: 1, CLOSED: 2, FAILED: 3 } as const
