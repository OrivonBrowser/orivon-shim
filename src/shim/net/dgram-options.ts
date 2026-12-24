// The options of a datagram socket, answered as Node 24 answers them.
//
// `setTTL` is carried by the datagrams of a browser that takes a time to live (dgram-socket.ts).
// Each call checks its arguments, and the state of the socket, in Node's order, and answers what Node answers; what a
// browser with multicast then does with it is dgram-multicast.ts's. In a browser without multicast the calls that only
// tune how a datagram travels (the loopback of multicast, broadcast, the interface a multicast leaves by) do nothing:
// it refuses every datagram to a multicast or broadcast address whatever the socket asked for (a send the browser
// refuses already reports success, see the table), and a membership of a group refuses as a call the caller has no
// right to make: `EACCES`, with `errno`, `syscall` and the reason, which is the shape of `refused.ts`. The size of the
// buffers does nothing in any browser. Where Node answers a bad argument or a group never joined with an error
// whatever the system holds, so does this file, with Node's own.
//
// `state` is where the socket is: `unbound` until its bind has settled (Node has no file descriptor to set an option
// on until then, and says `EBADF`), `bound`, and `closed`, which Node's calls answer with different internal errors
// and this file with the one the public API names, `ERR_SOCKET_DGRAM_NOT_RUNNING`.

import { invalidArgType } from '../arg-errors.js'
import { codedError, systemError, type NodeShapedError } from '../node-errors.js'
import { isIP } from './isip.js'

export type SocketState = 'unbound' | 'bound' | 'closed'

export function notRunning (): Error & { code: string } {
  return codedError(Error, 'ERR_SOCKET_DGRAM_NOT_RUNNING', 'Not running')
}

/** The error of an option set on a socket that has no file descriptor yet, or none any more. */
function unusable (state: SocketState, syscall: string): Error {
  return state === 'closed' ? notRunning() : systemError('EBADF', syscall)
}

/**
 * Node's `SystemError` for a buffer size set on a socket that is not bound: `ERR_SOCKET_BUFFER_SIZE`, which carries
 * the failed call in `info`.
 */
function bufferSizeError (call: string): Error {
  const info = { code: 'EBADF', message: 'bad file descriptor', errno: -9, syscall: call }
  const error = Object.assign(new Error(`Could not get or set buffer size: ${call} returned EBADF (bad file descriptor)`),
    { code: 'ERR_SOCKET_BUFFER_SIZE', info, errno: -9, syscall: call })
  Object.defineProperty(error, 'name', { value: 'SystemError', writable: true, configurable: true })
  return error
}

/**
 * `setTTL` and `setMulticastTTL`: a number the operating system takes, answered back. Node hands the number over as a
 * C `int`, so it is cut to 32 bits the way `| 0` does (`NaN` and the infinities become 0), and then refused outside
 * 1 to 255 for `setTTL` and 0 to 255 for `setMulticastTTL`, before the socket's own state is looked at.
 */
function timeToLive (syscall: string, lowest: number): (state: SocketState, ttl: unknown) => number {
  return (state, ttl) => {
    if (typeof ttl !== 'number') throw invalidArgType('ttl', 'of type number', ttl)
    if (state === 'closed') throw notRunning()
    const hops = ttl | 0
    if (hops < lowest || hops > 255) throw systemError('EINVAL', syscall)
    if (state === 'unbound') throw systemError('EBADF', syscall)
    return ttl
  }
}

export const setTTL = timeToLive('setTTL', 1)
export const setMulticastTTL = timeToLive('setMulticastTTL', 0)

export function setMulticastLoopback<T> (state: SocketState, flag: T): T {
  if (state !== 'bound') throw unusable(state, 'setMulticastLoopback')
  return flag
}

export function setBroadcast (state: SocketState): void {
  if (state !== 'bound') throw unusable(state, 'setBroadcast')
}

export function setMulticastInterface (state: SocketState, address: unknown): void {
  if (typeof address !== 'string') throw invalidArgType('interfaceAddress', 'of type string', address)
  if (state === 'closed') throw notRunning()
  if (isIP(address) === 0) throw systemError('EINVAL', 'setMulticastInterface')
  // A group is no interface of this computer.
  if (isGroup(address)) throw systemError('EADDRNOTAVAIL', 'setMulticastInterface')
  if (state === 'unbound') throw systemError('EBADF', 'setMulticastInterface')
}

/** `setRecvBufferSize` and `setSendBufferSize`: a size of 0 to 2^32 - 1, which nothing here applies. */
export function setBufferSize (call: 'uv_recv_buffer_size' | 'uv_send_buffer_size'): (state: SocketState, size: unknown) => void {
  return (state, size) => {
    if ((size as number) >>> 0 !== size) throw codedError(TypeError, 'ERR_SOCKET_BAD_BUFFER_SIZE', 'Buffer size must be a positive integer')
    if (state === 'closed') throw notRunning()
    if (state === 'unbound') throw bufferSizeError(call)
  }
}

/** An address from 224.0.0.0 to 239.255.255.255, or an IPv6 one that begins `ff`: one a group can have. */
export function isGroup (address: string): boolean {
  const family = isIP(address)
  if (family === 4) return Number(address.split('.')[0]) >= 224 && Number(address.split('.')[0]) <= 239
  return family === 6 && /^ff/i.test(address)
}

/** The refusal of a group call by a browser with multicast: the permission is not held, or the socket reaches this computer alone. */
export function noDiscovery (syscall: string): NodeShapedError {
  return refusedGroup(syscall, 'Orivon joins a multicast group only for a site with the net.udp.discovery permission, from a socket bound on every interface.')
}

/** The refusal of a socket asked to join a group. */
function noMulticast (syscall: string): NodeShapedError {
  return refusedGroup(syscall, 'Orivon does not join multicast groups: a Web3site\'s sockets send and receive datagrams to and from one address at a time.')
}

function refusedGroup (syscall: string, why: string): NodeShapedError {
  const fields = systemError('EACCES', syscall)
  return Object.assign(new Error(`${syscall} EACCES - ${why}`), fields, { orivonCode: 'denied' as const })
}

export function needsGroup (address: unknown): void {
  if (address === undefined || address === null || address === '' || address === false || address === 0) {
    throw codedError(TypeError, 'ERR_MISSING_ARGS', 'The "multicastAddress" argument must be specified')
  }
}

export function addMembership (state: SocketState, group: unknown): never {
  needsGroup(group)
  if (state === 'closed') throw notRunning()
  throw isGroup(String(group)) ? noMulticast('addMembership') : systemError('EINVAL', 'addMembership')
}

/** No group was ever joined, so a drop is Node's answer for a group the socket is not a member of. */
export function dropMembership (state: SocketState, group: unknown): never {
  needsGroup(group)
  if (state === 'closed') throw notRunning()
  throw systemError(isIP(String(group)) === 0 ? 'EINVAL' : 'EADDRNOTAVAIL', 'dropMembership')
}

export function sourceAndGroup (state: SocketState, source: unknown, group: unknown): void {
  if (typeof source !== 'string') throw invalidArgType('sourceAddress', 'of type string', source)
  if (typeof group !== 'string') throw invalidArgType('groupAddress', 'of type string', group)
  if (state === 'closed') throw notRunning()
}

export function addSourceSpecificMembership (state: SocketState, source: unknown, group: unknown): never {
  sourceAndGroup(state, source, group)
  throw isIP(source as string) !== 0 && isGroup(group as string) ? noMulticast('addSourceSpecificMembership') : systemError('EINVAL', 'addSourceSpecificMembership')
}

/** A source membership never joined is `EINVAL` in Node. */
export function dropSourceSpecificMembership (state: SocketState, source: unknown, group: unknown): never {
  sourceAndGroup(state, source, group)
  throw systemError('EINVAL', 'dropSourceSpecificMembership')
}
