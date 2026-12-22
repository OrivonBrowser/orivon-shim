// A listening `net.Server` given to the other end of an IPC channel. The side that holds the listener accepts, and gives
// each connection in turn to itself and to those it shared the server with, as `cluster`'s round robin does; a
// connection for another process travels as a passed socket (passed-socket.ts). Both ends talk over a channel of the app
// (../origin-channel.ts) with a random name.

import type { TcpServer, TcpSocket } from '../../contracts/handles.js'
import { randomName } from '../cluster/relay-link.js'
import { kHandleRef, ownLiveness, trackHandle } from '../net/handle-ref.js'
import type { Listener } from '../net/listener.js'
import { callIn } from '../net/frames.js'
import { handleClass, kAdopt, kRelease, kShare } from '../net/passable.js'
import { Server, type ServerShare } from '../net/server.js'
import { Socket } from '../net/socket.js'
import { originChannel, type OriginChannel } from '../origin-channel.js'
import { carriedHandle, carrySocket, type Held, type PassedSocket } from './passed-socket.js'

export interface PassedServer { readonly channel: string, readonly address: string, readonly port: number }

type Frame =
  | { readonly t: 'hello' }
  | { readonly t: 'bye' }
  | { readonly t: 'conn', readonly socket: PassedSocket }

/** A connection given to another process. */
interface Given { readonly passed: PassedSocket, readonly held: Held, to: Peer }

interface Peer { readonly bus: OriginChannel<Frame>, ready: boolean, readonly given: Set<Given> }

class Share implements ServerShare {
  readonly peers = new Set<Peer>()
  #turn = 0
  /** Set once the server closed while others still accept. */
  #listener: Listener | undefined

  offer (handle: TcpSocket, listener: Listener, server?: Server): boolean {
    const ready = [...this.peers].filter((peer) => peer.ready)
    const own = server !== undefined && server.listenerCount('connection') > 0 ? 1 : 0
    if (ready.length === 0) return false
    const at = this.#turn++ % (ready.length + own)
    if (at >= ready.length) return false
    const socket = Socket.fromAccepted(handle, { allowHalfOpen: true })
    listener.track(socket)
    let given: Given | undefined
    // What a detached socket still says when it closes (passed-socket.ts).
    // orivon:locked-global -- a mark on a socket object, which is no page global
    Object.defineProperty(socket, kRelease, { value: () => { if (given !== undefined) given.to.given.delete(given); void listener.untrack(socket) }, configurable: true })
    const { passed, held } = carrySocket(socket, false, () => {})
    given = { passed, held, to: ready[at]! }
    this.#give(given, ready[at]!)
    return true
  }

  #give (given: Given, to: Peer): void {
    given.to = to
    to.given.add(given)
    to.bus.postMessage({ t: 'conn', socket: given.passed } satisfies Frame)
  }

  /**
   * What `peer`, which takes no more, was given and never opened: Node leaves a connection nobody accepted in the queue,
   * so another that listens takes it, here `server` itself when no other process does. With none, its client is closed.
   */
  pass (peer: Peer, server: Server): void {
    for (const given of [...peer.given]) {
      if (given.held.waiting?.() !== true) continue
      peer.given.delete(given)
      const next = [...this.peers].find((other) => other.ready)
      if (next !== undefined) this.#give(given, next)
      else if (server.listening && server.listenerCount('connection') > 0) callIn(server.listenedIn, () => { server.accept(carriedHandle(given.passed, () => {})) })
      else given.held.peerGone()
    }
  }

  keep (listener: Listener): boolean {
    if (this.peers.size === 0) return false
    this.#listener = listener
    listener.adopt({
      listenedIn: undefined,
      accept: (handle) => { if (!this.offer(handle, listener)) handle.close().catch(() => {}) },
      ended: () => {},
      failed: () => {}
    })
    return true
  }

  drop (peer: Peer): void {
    if (!this.peers.delete(peer)) return
    peer.bus.close()
    if (this.peers.size === 0) void this.#listener?.leave()
  }
}

/** Shares `server`, which stays here, with whoever opens the returned name. */
export function carryServer (server: Server): { passed: PassedServer, held: Held } {
  const host = server as Server & { [kShare]?: Share }
  const share = host[kShare] ?? new Share()
  host[kShare] = share
  const channel = `orivon-handle:${randomName()}`
  const peer: Peer = { bus: originChannel(channel, 'pair'), ready: false, given: new Set() }
  share.peers.add(peer)
  peer.bus.onmessage = ({ data }) => {
    if (data.t === 'hello') peer.ready = true
    else if (data.t === 'bye') {
      share.drop(peer)
      // What it opened before it closed says so on a channel of its own, which is let through first.
      setTimeout(() => { share.pass(peer, server) }, 50)
    }
  }
  // The other process is over: what it had not opened goes on to another, what it held is closed.
  const peerGone = (): void => {
    share.drop(peer)
    share.pass(peer, server)
    for (const given of [...peer.given]) given.held.peerGone()
  }
  const { address, port } = server.address() as { address: string, port: number }
  return { passed: { channel, address, port }, held: { id: channel, peerGone } }
}

/** The listening `net.Server` of a server the other end holds. */
export function receiveServer (passed: PassedServer): { server: Server, held: Held } {
  const bus = originChannel<Frame>(passed.channel, 'pair')
  const reference = trackHandle(ownLiveness())
  let accepted!: ReadableStreamDefaultController<TcpSocket>
  let settle!: () => void
  let open = true
  const closed = new Promise<void>((resolve) => { settle = resolve })
  const close = async (): Promise<void> => {
    if (!open) return
    open = false
    bus.postMessage({ t: 'bye' } satisfies Frame)
    setTimeout(() => { bus.close() }, 0)
    reference.release()
    accepted.close()
    settle()
  }
  const handle: TcpServer = Object.assign({
    id: passed.channel,
    closed,
    close,
    connections: new ReadableStream<TcpSocket>({ start (controller) { accepted = controller } }),
    localAddress: passed.address,
    localPort: passed.port
  }, { [kHandleRef]: reference.set })
  const made = handleClass('net.Server', Server)
  const server = new made(async () => handle)
  server[kAdopt](handle)
  bus.onmessage = ({ data }) => {
    if (data.t !== 'conn' || !open) return
    accepted.enqueue(carriedHandle(data.socket, () => {}))
  }
  bus.onaway = () => { server.close() }
  bus.postMessage({ t: 'hello' } satisfies Frame)
  return { server, held: { id: passed.channel, peerGone: () => { server.close() } } }
}
