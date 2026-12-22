// Two joined sockets, as `socketpair(AF_UNIX)` makes them: two conduits, one for each direction, of bytes for a stream and
// of whole messages for datagrams.

import type { Budget } from '../budget.js'
import { writeInPieces } from '../pieces.js'
import type { Call, Readiness } from '../types.js'
import { Conduit, type SendOptions, type Taken } from './conduit.js'
import type { LocalSocket } from './local-socket.js'
import { IDLE, KernelFile, RIGHT } from './open-file.js'

/** preview1's filetypes of the two kinds of socket. */
const SOCKET_DGRAM = 5
const SOCKET_STREAM = 6
const RIGHTS = RIGHT.FD_READ | RIGHT.FD_WRITE | RIGHT.FDSTAT_SET_FLAGS | RIGHT.FILESTAT_GET | RIGHT.POLL |
  RIGHT.SOCK_SHUTDOWN | RIGHT.SOCK_RECV | RIGHT.SOCK_SEND | RIGHT.SOCK_ADDR_LOCAL | RIGHT.SOCK_ADDR_REMOTE |
  RIGHT.SOCK_RECV_FROM | RIGHT.SOCK_SEND_TO

class PairEnd extends KernelFile implements LocalSocket {
  readonly kind = 'socket' as const
  readonly local = true as const
  readonly filetype: number
  readonly socketType: 'stream' | 'dgram'
  readonly #input: Conduit
  readonly #output: Conduit
  readonly #stops: ReadonlyArray<() => void>

  constructor (input: Conduit, output: Conduit) {
    super(RIGHTS)
    this.#input = input
    this.#output = output
    this.socketType = input.messages ? 'dgram' : 'stream'
    this.filetype = input.messages ? SOCKET_DGRAM : SOCKET_STREAM
    this.#stops = [input.onChange(() => this.changed()), output.onChange(() => this.changed()), output.budget.onChange(() => this.changed())]
  }

  readiness (): Readiness {
    const input = this.#input
    const output = this.#output
    const over = input.ended || input.broken
    return {
      ...IDLE,
      readable: input.hasInput || input.broken,
      writable: output.hasRoom || output.ended,
      readClosed: over,
      hangup: over && (output.ended || output.broken),
      available: input.available,
      inputEdge: input.inputEdge,
      outputEdge: output.outputEdge
    }
  }

  async receive (call: Call, max: number, options: { readonly dontWait?: boolean, readonly peek?: boolean, readonly waitAll?: boolean }): Promise<Taken> {
    return await this.#input.receive(call, max, { ...options, dontWait: this.nonBlocking || options.dontWait === true })
  }

  async send (call: Call, data: Uint8Array, options: Partial<SendOptions>): Promise<number> {
    return await this.#output.send(call, data, { ...options, dontWait: this.nonBlocking || options.dontWait === true })
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    return (await this.receive(call, max, {})).data
  }

  async write (call: Call, data: Uint8Array): Promise<number> {
    return await this.send(call, data, {})
  }

  /** A datagram is one whole message; only a stream may be taken in parts. */
  async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    if (this.socketType === 'dgram') return await this.write(call, slice(0, length))
    return await writeInPieces(length, slice, async (piece) => await this.write(call, piece))
  }

  shutdown (read: boolean, write: boolean): void {
    if (read) this.#input.breakOff()
    if (write) this.#output.end()
  }

  override release (): void {
    for (const stop of this.#stops) stop()
    this.#output.end()
    this.#input.breakOff()
  }
}

export function createSocketPair (messages: boolean, budget?: Budget): readonly [LocalSocket, LocalSocket] {
  const one = new Conduit(messages, budget)
  const other = new Conduit(messages, budget)
  return [new PairEnd(one, other), new PairEnd(other, one)]
}
