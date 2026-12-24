// The socket calls of Linux that open and join: socket, socketpair, bind, listen, accept, connect, the names, shutdown,
// the options. Addresses are read and written as sockets/sockaddr.ts lays them out. What moves bytes is
// linux-messages.ts; `ioctl` is linux-ioctl.ts, which asks `Socket.ioctl`.

import { budgetOf } from '../budget.js'
import { addBoth } from '../descriptors.js'
import type { Call } from '../types.js'
import { anyAddress } from '../sockets/address.js'
import { credentialsOf } from '../sockets/ancillary.js'
import { fail, failWith } from '../sockets/errnos.js'
import { familyNet } from '../sockets/family.js'
import { AF, EX, SOCK } from '../sockets/linux-numbers.js'
import { NetlinkSocket, NETLINK } from '../sockets/netlink.js'
import { addressOut, readAddress, writeAddressTo, type Address } from '../sockets/sockaddr.js'
import { getOption, setOption } from '../sockets/sockopt.js'
import { NONBLOCK, type Socket } from '../sockets/socket.js'
import { TcpSocket } from '../sockets/tcp.js'
import { UdpSocket } from '../sockets/udp.js'
import { createSocketPair, UnixSocket, type UnixType } from '../sockets/unix.js'
import { socketAt } from './linux-messages.js'
import type { LinuxCalls } from './linux.js'

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

const PROTOCOL = { ICMP: 1, TCP: 6, UDP: 17 } as const

function typeOf (type: number): number {
  if ((type & ~(SOCK.TYPE | SOCK.NONBLOCK | SOCK.CLOEXEC)) !== 0) fail('INVAL')
  return type & SOCK.TYPE
}

function unixType (type: number): UnixType {
  if (type === SOCK.STREAM) return 'stream'
  if (type === SOCK.DGRAM || type === SOCK.RAW) return 'dgram'
  if (type === SOCK.SEQPACKET) return 'seqpacket'
  return failWith(EX.SOCKTNOSUPPORT)
}

/** A new socket, or the errno Linux answers an ordinary user for the family, type and protocol. */
function make (call: Call, family: number, type: number, protocol: number): Socket {
  const net = familyNet(call.kernel)
  if (family === AF.UNIX) {
    const kind = unixType(type)
    if (protocol !== 0 && protocol !== 1) fail('PROTONOSUPPORT')
    return new UnixSocket(net, kind)
  }
  if (family === AF.NETLINK) {
    if (type !== SOCK.RAW && type !== SOCK.DGRAM) failWith(EX.SOCKTNOSUPPORT)
    if (protocol !== NETLINK.ROUTE && protocol !== NETLINK.KOBJECT_UEVENT) fail('PROTONOSUPPORT')
    return new NetlinkSocket(net, protocol, type)
  }
  if (family !== AF.INET && family !== AF.INET6) fail('AFNOSUPPORT')
  // No protocol is no raw socket at all; naming one is what an ordinary user may not.
  if (type === SOCK.RAW) fail(protocol === 0 ? 'PROTONOSUPPORT' : 'PERM')
  const version = family === AF.INET ? 4 : 6
  if (type === SOCK.STREAM) {
    if (protocol !== 0 && protocol !== PROTOCOL.TCP) fail('PROTONOSUPPORT')
    return new TcpSocket(net, version)
  }
  if (type === SOCK.DGRAM) {
    // A ping socket is for the groups `net.ipv4.ping_group_range` names, none by default.
    if (protocol === PROTOCOL.ICMP) fail('ACCES')
    if (protocol !== 0 && protocol !== PROTOCOL.UDP) fail('PROTONOSUPPORT')
    return new UdpSocket(net, version)
  }
  return failWith(EX.SOCKTNOSUPPORT)
}

function add (call: Call, file: Socket, type: number): number {
  if ((type & SOCK.NONBLOCK) !== 0) file.flags |= NONBLOCK
  return call.fds.add(file, { closeOnExec: (type & SOCK.CLOEXEC) !== 0 })
}

function localName (socket: Socket): Address {
  if (socket instanceof UnixSocket) return { family: 'unix', name: socket.name }
  if (socket instanceof NetlinkSocket) return { family: 'netlink', pid: socket.portId, groups: 0 }
  return { family: 'inet', endpoint: socket.localEndpoint() }
}

function peerName (socket: Socket): Address {
  if (socket instanceof UnixSocket) return { family: 'unix', name: socket.peerName }
  if (socket instanceof NetlinkSocket) return { family: 'netlink', pid: 0, groups: 0 }
  return { family: 'inet', endpoint: socket.peerEndpoint() }
}

async function bind (call: Call, fd: number, ptr: number, length: number): Promise<number> {
  const socket = socketAt(call, fd)
  const address = readAddress(call, ptr, length)
  if (socket instanceof UnixSocket) {
    if (address.family !== 'unix') fail('INVAL')
    await socket.bindName(call, address.name)
  } else if (socket instanceof NetlinkSocket) {
    if (address.family !== 'netlink') fail('INVAL')
    socket.bindPort(call, address.pid)
  } else if (address.family === 'unspec' && socket.family === 4 && length >= 16) {
    await socket.bind(call, { address: anyAddress(4), port: 0 })
  } else {
    if (address.family !== 'inet') fail('AFNOSUPPORT')
    await socket.bind(call, address.endpoint)
  }
  return 0
}

async function connect (call: Call, fd: number, ptr: number, length: number): Promise<number> {
  const socket = socketAt(call, fd)
  const address = readAddress(call, ptr, length)
  if (socket instanceof UnixSocket) {
    if (address.family !== 'unix' && address.family !== 'unspec') fail('AFNOSUPPORT')
    await socket.connectName(call, address.family === 'unix' ? address.name : undefined, credentialsOf(call.process))
  } else if (socket instanceof NetlinkSocket) {
    if (address.family !== 'netlink') fail('INVAL')
    socket.bindPort(call, 0)
  } else if (address.family === 'unspec') {
    if (socket instanceof UdpSocket) socket.disconnect()
    else fail('AFNOSUPPORT')
  } else {
    if (address.family !== 'inet') fail('AFNOSUPPORT')
    await socket.connect(call, address.endpoint)
  }
  return 0
}

async function accept (call: Call, fd: number, ptr: number, lengthPtr: number, flags: number): Promise<number> {
  if ((flags & ~(SOCK.NONBLOCK | SOCK.CLOEXEC)) !== 0) fail('INVAL')
  const socket = socketAt(call, fd)
  const out = addressOut(call, ptr, lengthPtr)
  // Before the connection leaves the queue, as Linux takes the number first: a full table leaves it waiting.
  call.fds.checkRoom()
  const { file, peer } = await socket.accept(call)
  if (out !== undefined) writeAddressTo(call, out, file instanceof UnixSocket ? { family: 'unix', name: file.peerName } : { family: 'inet', endpoint: peer })
  file.flags = 0
  return add(call, file, flags)
}

export const linuxSockets: LinuxCalls = {
  198: async (call, family, type, protocol) => {
    const kind = int(type)
    return add(call, make(call, int(family), typeOf(kind), int(protocol)), kind)
  },
  199: async (call, family, type, protocol, out) => {
    const kind = int(type)
    const sock = typeOf(kind)
    if (pointer(out) === 0) fail('FAULT')
    if (int(family) !== AF.UNIX) {
      // Linux pairs only Unix sockets: another is made first, with its own errors, and then refused.
      make(call, int(family), sock, int(protocol)).release()
      fail('NOTSUP')
    }
    if (int(protocol) !== 0 && int(protocol) !== 1) fail('PROTONOSUPPORT')
    const at = pointer(out)
    call.memory.bytes(at, 8)
    const pair = createSocketPair(unixType(sock), budgetOf(call.kernel), credentialsOf(call.process))
    if ((kind & SOCK.NONBLOCK) !== 0) for (const end of pair) end.flags |= NONBLOCK
    const [first, second] = await addBoth(call.fds, pair, { closeOnExec: (kind & SOCK.CLOEXEC) !== 0 })
    call.memory.u32(at, first)
    call.memory.u32(at + 4, second)
    return 0
  },
  200: async (call, fd, address, length) => await bind(call, int(fd), pointer(address), int(length)),
  201: async (call, fd, backlog) => {
    await socketAt(call, int(fd)).listen(call, int(backlog))
    return 0
  },
  202: async (call, fd, address, length) => await accept(call, int(fd), pointer(address), pointer(length), 0),
  242: async (call, fd, address, length, flags) => await accept(call, int(fd), pointer(address), pointer(length), int(flags)),
  203: async (call, fd, address, length) => await connect(call, int(fd), pointer(address), int(length)),
  204: (call, fd, address, length) => {
    const socket = socketAt(call, int(fd))
    const out = addressOut(call, pointer(address), pointer(length)) ?? fail('FAULT')
    writeAddressTo(call, out, localName(socket))
    return 0
  },
  205: (call, fd, address, length) => {
    const socket = socketAt(call, int(fd))
    const out = addressOut(call, pointer(address), pointer(length)) ?? fail('FAULT')
    writeAddressTo(call, out, peerName(socket))
    return 0
  },
  208: async (call, fd, level, name, value, length) => {
    await setOption(call, socketAt(call, int(fd)), int(level), int(name), pointer(value), int(length))
    return 0
  },
  209: (call, fd, level, name, value, length) => {
    getOption(call, socketAt(call, int(fd)), int(level), int(name), pointer(value), pointer(length))
    return 0
  },
  210: (call, fd, how) => {
    // The C library's SHUT_RD, SHUT_WR and SHUT_RDWR are WASIX's 1, 2 and 3.
    const value = int(how)
    if (value < 1 || value > 3) fail('INVAL')
    socketAt(call, int(fd)).shutdown((value & 1) !== 0, (value & 2) !== 0)
    return 0
  }
}
