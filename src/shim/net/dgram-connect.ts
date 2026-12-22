// `dgram.Socket#connect`, `disconnect` and `remoteAddress`, and what a connected socket changes. `orivon.net.udpBind`
// has no connected socket, so the peer is held here: a send goes to it, and a datagram from anyone else is dropped
// before the app sees it, as the system drops it in Node. `dgram-socket.ts` calls `installConnect` once on its class.

import { codedError, toNodeError } from '../node-errors.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'
import { validatePort } from './args.js'
import { invalidArgType } from '../arg-errors.js'
import { notRunning } from './dgram-options.js'
import { isIP } from './isip.js'
import type { Socket } from './dgram-socket.js'

interface Peer { readonly address: string, readonly port: number }

/** A socket is absent while it is disconnected; `'connecting'` from connect() until the name is resolved. */
const peers = new WeakMap<object, Peer | 'connecting'>()

/** What the class keeps that connect needs: whether a bind was asked for, and how a name is resolved. */
interface Internals {
  handle: object | null
  bindPromise: Promise<unknown> | null
  closing: boolean
  lookupFn: (hostname: string) => Promise<string>
}

const internalsOf = (socket: Socket): Internals => socket as unknown as Internals

const alreadyConnected = (): Error => codedError(Error, 'ERR_SOCKET_DGRAM_IS_CONNECTED', 'Already connected')
const notConnected = (): Error => codedError(Error, 'ERR_SOCKET_DGRAM_NOT_CONNECTED', 'Not connected')

function peerOf (socket: Socket): Peer | undefined {
  const held = peers.get(socket)
  return held === 'connecting' ? undefined : held
}

function connectSocket (socket: Socket, port: unknown, address?: unknown, callback?: unknown): void {
  const validated = validatePort(port, 'Port', false)
  if (typeof address === 'function') { callback = address; address = '' }
  if (address !== undefined && typeof address !== 'string') throw invalidArgType('address', 'of type string', address)
  if (peers.has(socket)) throw alreadyConnected()
  const state = internalsOf(socket)
  if (state.closing) throw notRunning()
  peers.set(socket, 'connecting')
  const listener = typeof callback === 'function' ? callback as (error?: Error) => void : undefined
  if (listener !== undefined) socket.once('connect', listener as () => void)

  const failed = (error: unknown): void => {
    peers.delete(socket)
    if (listener !== undefined) socket.removeListener('connect', listener as () => void)
    const shaped = error as Error
    queueFromEventLoop(() => { if (listener !== undefined) listener(shaped); else socket.emit('error', shaped) })
  }
  const resolve = (): void => {
    const host = typeof address === 'string' && address !== '' ? address : '127.0.0.1'
    const resolved = isIP(host) !== 0 ? Promise.resolve(host) : state.lookupFn(host)
    resolved.then((found) => {
      if (state.closing || peers.get(socket) !== 'connecting') return
      peers.set(socket, { address: found, port: validated })
      fromEventLoop(() => { socket.emit('connect') })
    }, (error: unknown) => { if (!state.closing) failed(toNodeError(error, { syscall: 'getaddrinfo', hostname: host })) })
  }

  if (state.handle !== null) resolve()
  else {
    socket.once('listening', resolve)
    if (state.bindPromise === null) socket.bind()
  }
}

/** Node's send() on a connected socket: no port and no address, and the callback where the offset stands. */
function connectedArgs (peer: Peer, args: readonly unknown[]): unknown[] {
  const [message, offset, length, port, address] = args
  if (typeof length === 'number') {
    const callback = typeof port === 'function' ? port : args[5]
    if ((typeof port !== 'function' && Boolean(port)) || Boolean(address)) throw alreadyConnected()
    return [message, offset, length, peer.port, peer.address, callback]
  }
  if (Boolean(port) || Boolean(address)) throw alreadyConnected()
  return [message, peer.port, peer.address, typeof offset === 'function' ? offset : undefined]
}

export function installConnect (SocketClass: typeof Socket): void {
  const proto = SocketClass.prototype as unknown as Record<string, unknown>
  const { send, emit, address } = SocketClass.prototype
  const methods = {
    connect (this: Socket, port: unknown, address?: unknown, callback?: unknown): void { connectSocket(this, port, address, callback) },

    disconnect (this: Socket): void {
      if (peerOf(this) === undefined) throw notConnected()
      peers.delete(this)
    },

    remoteAddress (this: Socket): { address: string, family: string, port: number } {
      if (internalsOf(this).closing) throw notRunning()
      const peer = peerOf(this)
      if (peer === undefined) throw notConnected()
      return { address: peer.address, family: isIP(peer.address) === 6 ? 'IPv6' : 'IPv4', port: peer.port }
    },

    send (this: Socket, ...args: unknown[]): void {
      const peer = peerOf(this)
      send.apply(this, peer === undefined || internalsOf(this).closing ? args : connectedArgs(peer, args))
    },

    emit (this: Socket, event: string | symbol, ...args: unknown[]): boolean {
      const peer = event === 'message' ? peerOf(this) : undefined
      const from = args[1] as { address?: string, port?: number } | undefined
      if (peer !== undefined && (from?.address !== peer.address || from.port !== peer.port)) return false
      return emit.call(this, event, ...args)
    },

    /** A socket bound to every interface and connected to this device is on loopback, as the system reports it. */
    address (this: Socket): { address: string, port: number, family: string } {
      const local = address.call(this)
      return local.address === '0.0.0.0' && peerOf(this)?.address.startsWith('127.') === true ? { ...local, address: '127.0.0.1' } : local
    }
  }
  for (const [name, method] of Object.entries(methods)) proto[name] = method
}
