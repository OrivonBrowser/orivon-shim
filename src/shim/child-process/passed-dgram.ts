// A bound `dgram.Socket` given to the other end of an IPC channel. The side that holds the socket gives each datagram in
// turn to itself and to those it shared it with, and sends what they send, over a channel of the app
// (../origin-channel.ts) with a random name.

import type { Datagram, UdpSocket } from '../../contracts/handles.js'
import { randomName } from '../cluster/relay-link.js'
import { Socket, type DatagramShare } from '../net/dgram-socket.js'
import { kHandleRef, ownLiveness, trackHandle } from '../net/handle-ref.js'
import { handleClass, kAdopt, kShare } from '../net/passable.js'
import { originChannel, type OriginChannel } from '../origin-channel.js'
import type { Held } from './passed-socket.js'

export interface PassedDatagram { readonly channel: string, readonly address: string, readonly port: number }

type Frame =
  | { readonly t: 'hello' }
  | { readonly t: 'bye' }
  | { readonly t: 'in', readonly datagram: Datagram }
  /** The other end has a datagram of `size` bytes it was sent. */
  | { readonly t: 'taken', readonly size: number }
  | { readonly t: 'out', readonly id: number, readonly datagram: Datagram }
  | { readonly t: 'sent', readonly id: number, readonly error?: unknown }

/** What one end may have on its way and not taken: about what a socket's receive buffer holds. Past it, datagrams drop. */
const UNTAKEN_BYTES = 1 << 20
/** Counted for a datagram beside its bytes, so a flood of empty ones is bounded too. */
const DATAGRAM_BYTES = 256

interface Peer { readonly bus: OriginChannel<Frame>, ready: boolean, untaken: number }

class Share implements DatagramShare {
  readonly peers = new Set<Peer>()
  #turn = 0
  /** Set once the socket closed while others still receive. */
  #handle: UdpSocket | undefined
  writer: WritableStreamDefaultWriter<Datagram> | undefined

  offer (datagram: Datagram, socket?: Socket): boolean {
    const ready = [...this.peers].filter((peer) => peer.ready)
    if (ready.length === 0) return false
    const own = this.#handle === undefined && socket !== undefined && socket.listenerCount('message') > 0 ? 1 : 0
    const room = ready.filter((peer) => peer.untaken < UNTAKEN_BYTES)
    // With no room anywhere it is this socket's where it listens, and otherwise dropped.
    if (room.length === 0) return own === 0
    const at = this.#turn++ % (room.length + own)
    if (at >= room.length) return false
    const peer = room[at]!
    peer.untaken += datagram.data.byteLength + DATAGRAM_BYTES
    peer.bus.postMessage({ t: 'in', datagram } satisfies Frame)
    return true
  }

  keep (handle: UdpSocket): boolean {
    if (this.peers.size === 0) return false
    this.#handle = handle
    return true
  }

  drop (peer: Peer): void {
    if (!this.peers.delete(peer)) return
    peer.bus.close()
    if (this.peers.size === 0) this.#handle?.close().catch(() => {})
  }
}

/** Shares the bound `socket`, which stays here, with whoever opens the returned name. */
export function carryDatagram (socket: Socket): { passed: PassedDatagram, held: Held } {
  const host = socket as Socket & { [kShare]?: Share }
  const share = host[kShare] ?? new Share()
  host[kShare] = share
  share.writer ??= (socket as unknown as { writer: WritableStreamDefaultWriter<Datagram> }).writer
  const channel = `orivon-handle:${randomName()}`
  const peer: Peer = { bus: originChannel(channel, 'pair'), ready: false, untaken: 0 }
  share.peers.add(peer)
  peer.bus.onmessage = ({ data: frame }) => {
    if (frame.t === 'hello') peer.ready = true
    else if (frame.t === 'bye') share.drop(peer)
    else if (frame.t === 'taken') peer.untaken -= frame.size + DATAGRAM_BYTES
    else if (frame.t === 'out') {
      share.writer!.write(frame.datagram).then(
        () => { if (share.peers.has(peer)) peer.bus.postMessage({ t: 'sent', id: frame.id } satisfies Frame) },
        (error: unknown) => { if (share.peers.has(peer)) peer.bus.postMessage({ t: 'sent', id: frame.id, error } satisfies Frame) })
    }
  }
  const { address, port } = socket.address()
  return { passed: { channel, address, port }, held: { id: channel, peerGone: () => { share.drop(peer) } } }
}

/** The bound `dgram.Socket` of a socket the other end holds. */
export function receiveDatagram (passed: PassedDatagram): { socket: Socket, held: Held } {
  const bus = originChannel<Frame>(passed.channel, 'pair')
  const reference = trackHandle(ownLiveness())
  const sending = new Map<number, { done: () => void, failed: (error: unknown) => void }>()
  let sent = 0
  let open = true
  let received!: ReadableStreamDefaultController<Datagram>
  let settle!: () => void
  const closed = new Promise<void>((resolve) => { settle = resolve })
  const close = async (): Promise<void> => {
    if (!open) return
    open = false
    bus.postMessage({ t: 'bye' } satisfies Frame)
    setTimeout(() => { bus.close() }, 0)
    reference.release()
    received.close()
    settle()
  }
  const handle = {
    [kHandleRef]: reference.set,
    id: passed.channel,
    closed,
    close,
    localAddress: passed.address,
    localPort: passed.port,
    readable: new ReadableStream<Datagram>({ start (controller) { received = controller } }),
    writable: new WritableStream<Datagram>({
      write: async (datagram) => await new Promise<void>((done, failed) => {
        sending.set(++sent, { done, failed })
        bus.postMessage({ t: 'out', id: sent, datagram } satisfies Frame)
      })
    }),
    refusals: new ReadableStream()
  }
  bus.onmessage = ({ data: frame }) => {
    if (frame.t === 'in') {
      bus.postMessage({ t: 'taken', size: frame.datagram.data.byteLength } satisfies Frame)
      if (open) received.enqueue(frame.datagram)
    } else if (frame.t === 'sent') {
      const waiting = sending.get(frame.id)
      sending.delete(frame.id)
      if (frame.error === undefined) waiting?.done()
      else waiting?.failed(frame.error)
    }
  }
  const made = handleClass('dgram.Socket', Socket)
  const socket = new made(async () => handle as unknown as UdpSocket)
  socket[kAdopt](handle as unknown as UdpSocket)
  bus.onaway = () => { if (open) socket.close() }
  bus.postMessage({ t: 'hello' } satisfies Frame)
  return { socket, held: { id: passed.channel, peerGone: () => { if (open) socket.close() } } }
}
