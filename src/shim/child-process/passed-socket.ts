// A connected socket given to the other end of an IPC channel. A page has no handle to give away, so the side that holds
// the real socket keeps it and carries its bytes and events over a relay link (../cluster/relay-link.ts), under a random
// name, and the other side makes a `net.Socket` over that link.

import type { TcpSocket } from '../../contracts/handles.js'
import { endThenDestroy, type Linger } from '../cluster/linger.js'
import { randomName, RelayLink } from '../cluster/relay-link.js'
import { relayedSocket, type RelayedAddresses } from '../cluster/relay-socket.js'
import { kHandleRef, ownLiveness, trackHandle } from '../net/handle-ref.js'
import { handleClass, kFailed, kRelease } from '../net/passable.js'
import { Socket } from '../net/socket.js'
import { codedError } from '../node-errors.js'

export interface PassedSocket extends RelayedAddresses { readonly channel: string }

/** What one end holds of a handle that crossed: `peerGone` when the process at the other end is over. */
export interface Held {
  readonly id: string
  peerGone: () => void
  /** The other end has not opened what it was given. */
  waiting?: () => boolean
  /** The other end closed what it was given. */
  released?: () => void
}

/**
 * Carries `socket`, which stays here, to whoever opens the returned name. Unless `keepOpen`, the socket is detached from
 * the program as Node detaches it: no events, no address, a write fails `ERR_SOCKET_CLOSED`, and `destroy` leaves the
 * other side's connection alone.
 */
export function carrySocket (socket: Socket, keepOpen: boolean, done: () => void): { passed: PassedSocket, held: Held } {
  const passed: PassedSocket = {
    channel: `orivon-handle:${randomName()}`,
    remoteAddress: socket.remoteAddress as string,
    remotePort: socket.remotePort as number,
    localAddress: socket.localAddress as string,
    localPort: socket.localPort as number
  }
  const release = (socket as { [kRelease]?: () => void })[kRelease]
  const write = socket.write.bind(socket)
  const end = socket.end.bind(socket)
  const destroy = socket.destroy.bind(socket)
  const reset = socket.resetAndDestroy.bind(socket)
  if (!keepOpen) detach(socket, release, destroy)
  let link: RelayLink | undefined
  let over = false
  let heard = false
  let closedWith: boolean | undefined
  const finish = (): void => {
    if (over) return
    over = true
    done()
  }
  // It can close before the other end has opened it: that end is told when it does.
  // What was read and still waits for room on the link: an end or a close that ended well goes after it.
  let sent: Promise<void> = Promise.resolve()
  socket.once('close', (hadError: boolean) => {
    closedWith = hadError
    if (!heard) return
    const tell = (): void => {
      link!.close(hadError)
      finish()
    }
    if (hadError) tell()
    else void sent.then(tell)
  })
  // A closed connection lets go once what was written to it has left.
  let closing: Linger | undefined
  const drop = (hard: boolean): void => {
    // One that closed has nothing left to send, and no 'close' of its own to come that would end the wait.
    if (keepOpen || closedWith !== undefined) return
    if (hard) reset()
    else closing = endThenDestroy(socket, () => { end() }, () => { destroy() })
  }
  const opened = (): void => {
    heard = true
    if (closedWith !== undefined) { link!.close(closedWith); finish(); return }
    // Read to its end before it was given away: that 'end' will not come again.
    if (socket.readableEnded) link!.end()
    const onData = (chunk: Uint8Array): void => {
      socket.pause()
      sent = link!.send(chunk).then(() => { socket.resume() }, () => { if (!keepOpen) destroy() })
    }
    socket.on('data', onData)
    socket.on('end', () => { void sent.then(() => { link!.end() }) })
    socket.resume()
  }
  link = new RelayLink(passed.channel, {
    open: opened,
    data: (bytes) => {
      if (socket.writableEnded || over) link!.ack(bytes.length)
      else {
        write(bytes, (error?: Error | null) => {
          // A write that failed is the connection's failure, seen here first while its reading is paused.
          if (error !== null && error !== undefined && !keepOpen) destroy(error)
          closing?.moved()
          link!.ack(bytes.length)
        })
      }
    },
    end: () => { if (!keepOpen) end() },
    close: (hard) => { drop(hard); finish() }
  })
  return {
    passed,
    held: {
      id: passed.channel,
      peerGone: () => { link!.close(false); drop(false); finish() },
      waiting: () => !heard,
      released: () => { release?.() }
    }
  }
}

function detach (socket: Socket, release: (() => void) | undefined, fail: (error: Error) => unknown): void {
  socket.setTimeout(0)
  socket.removeAllListeners()
  socket.on('error', () => {})
  if (release !== undefined) socket.once('close', release)
  ;(socket as { allowHalfOpen: boolean }).allowHalfOpen = true
  Object.assign(socket, {
    remoteAddress: undefined,
    remotePort: undefined,
    localAddress: undefined,
    localPort: undefined,
    write: (...args: unknown[]): boolean => {
      const callback = args.find((arg): arg is (error: Error) => void => typeof arg === 'function')
      const error = codedError(Error, 'ERR_SOCKET_CLOSED', 'Socket is closed')
      queueMicrotask(() => { if (callback === undefined) socket.emit('error', error); else callback(error) })
      return false
    },
    end: () => socket,
    destroy: () => socket,
    resetAndDestroy: () => socket,
    [kFailed]: fail
  })
  // Node's detached socket is never destroyed, whatever becomes of the connection.
  Object.defineProperty(socket, 'destroyed', { get: () => false, configurable: true })
}

/** The `net.Socket` of a connection the other end carries. `closed` runs when this end has closed it. */
export function receiveSocket (passed: PassedSocket, closed: () => void): { socket: Socket, held: Held } {
  const socket = handleClass('net.Socket', Socket).fromAccepted(carriedHandle(passed, closed))
  return { socket, held: { id: passed.channel, peerGone: () => { socket.destroy() } } }
}

/** The connection the other end carries, as the handle a socket or a server's accept takes. */
export function carriedHandle (passed: PassedSocket, closed: () => void): TcpSocket {
  const carried = relayedSocket(passed.channel, passed, true)
  const reference = trackHandle(ownLiveness())
  const close = carried.close.bind(carried)
  let told = false
  const tell = (): void => {
    if (told) return
    told = true
    reference.release()
    closed()
  }
  const handle = Object.assign(carried, {
    [kHandleRef]: reference.set,
    close: async (): Promise<void> => { tell(); await close() }
  })
  void carried.closed.then(tell)
  return handle
}
