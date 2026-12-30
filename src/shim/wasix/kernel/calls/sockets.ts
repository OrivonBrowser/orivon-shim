// Sockets over orivon.net, and looking a name up. The open files are in ../sockets/; here each call reads what the
// program passed, hands it to the socket the descriptor names, and writes the answer back. A socket that lives in the
// kernel (a socket pair) or a pipe takes the plain send, receive and shutdown calls through the methods it has.

import { type Iovec, unsigned } from '../../../wasi/memory.js'
import { parseAddress } from '../../../wasi-p2/addresses.js'
import { Gone } from '../call.js'
import { E } from '../errno.js'
import { LIMITS } from '../limits.js'
import { isLocalSocket } from '../waiting/local-socket.js'
import type { Call, CallFamily, OpenFile } from '../types.js'
import { Positioned } from '../vfs/positioned.js'
import { addressFromBytes, readEndpoint, Tag, writeAddress, writeEndpoint, ADDRESS_SIZE, type Family } from '../sockets/address.js'
import { fail, failWith } from '../sockets/errnos.js'
import { familyNet } from '../sockets/family.js'
import { isFlagOption, isSizeOption, isTimeOption, Option } from '../sockets/options.js'
import { resolveName } from '../sockets/resolve.js'
import { NONBLOCK, type ReceiveFlags, type SendFlags, Socket, SOCKET_STREAM } from '../sockets/socket.js'
import { TcpSocket } from '../sockets/tcp.js'
import { UdpSocket } from '../sockets/udp.js'
import { UnixSocket } from '../sockets/unix.js'
import { gatherAt, writeInPieces } from '../pieces.js'
import { openedFile } from '../vfs/path-file.js'
import { ownedIovecs } from './files-args.js'

/** `__wasi_socktype`. */
const STREAM = 1
const DGRAM = 2
/** `__wasi_sock_proto`. */
const TCP = 6
const UDP = 17
/** `__wasi_riflags` and `__wasi_siflags`. */
const PEEK = 1
const WAITALL = 2
const TRUE_LENGTH = 4
const RECEIVE_DONTWAIT = 8
const SEND_DONTWAIT = 1
/** `__wasi_sdflags`. */
const SHUT_READ = 1
const SHUT_WRITE = 2
/** The C library's MSG_TRUNC, which is what `recvmsg` finds in `msg_flags`. */
const TRUNCATED = 0x20
const LONGEST_NAME = 1024

function socketOf (call: Call, fd: number): Socket {
  const file = openedFile(call, fd)
  return file instanceof Socket ? file : fail(file.pathOnly === true ? 'BADF' : 'NOTSOCK')
}

/** A socket whose name an `__wasi_addr_port_t` can hold. The published C library reads ENOTSOCK as AF_UNIX (`getsockname`). */
function networkSocketOf (call: Call, fd: number): Socket {
  const socket = socketOf(call, fd)
  return socket.family === 'unix' ? fail('NOTSOCK') : socket
}

/** The buffers a transfer names, at most one call's worth of bytes, every pointer checked before anything is done. */
function buffers (call: Call, ptr: number, count: number): { iovecs: Iovec[], total: number, all: number } {
  if (unsigned(count) > LIMITS.iovecs) fail('INVAL')
  const iovecs = ownedIovecs(call.memory.iovecs(ptr, count))
  let all = 0
  for (const iov of iovecs) {
    call.memory.bytes(iov.ptr, iov.len)
    all += iov.len
  }
  return { iovecs, total: Math.min(all, LIMITS.transferBytes), all }
}

async function open (call: Call, family: number, type: number, protocol: number, fdPtr: number): Promise<number> {
  if (family !== Tag.INET4 && family !== Tag.INET6 && family !== Tag.UNIX) fail('AFNOSUPPORT')
  if (type !== STREAM && type !== DGRAM) fail('NOTSUP')
  if ((protocol === TCP && type !== STREAM) || (protocol === UDP && type !== DGRAM)) fail('NOTSUP')
  call.memory.bytes(fdPtr, 4)
  const net = familyNet(call.kernel)
  const kind = family === Tag.UNIX ? 'unix' : family === Tag.INET4 ? 4 : 6
  const socket = kind === 'unix' ? new UnixSocket(net, type === STREAM ? 'stream' : 'dgram') : type === STREAM ? new TcpSocket(net, kind) : new UdpSocket(net, kind)
  call.memory.u32(fdPtr, call.fds.add(socket))
  return E.SUCCESS as number
}

async function accept (call: Call, fd: number, flags: number, fdPtr: number, addressPtr: number | undefined): Promise<number> {
  const socket = socketOf(call, fd)
  call.memory.bytes(fdPtr, 4)
  if (addressPtr !== undefined) call.memory.bytes(addressPtr, 20)
  // As Wasmer does: NONBLOCK asked of the new socket also makes this accept answer at once. mio's WASIX listener is
  // left blocking and counts on it.
  call.fds.checkRoom()
  const { file, peer } = await socket.accept(call, (flags & NONBLOCK) !== 0)
  file.flags = (flags & NONBLOCK) !== 0 || (socket.flags & NONBLOCK) !== 0 ? NONBLOCK : 0
  call.memory.u32(fdPtr, call.fds.add(file))
  if (addressPtr !== undefined) writeEndpoint(call.memory, addressPtr, peer)
  return E.SUCCESS as number
}

async function receive (call: Call, fd: number, iovsPtr: number, count: number, flags: number, lengthPtr: number, flagsPtr: number, addressPtr: number | undefined): Promise<number> {
  const file = openedFile(call, fd)
  const { iovecs, total } = buffers(call, iovsPtr, count)
  call.memory.bytes(lengthPtr, 4)
  call.memory.bytes(flagsPtr, 2)
  if (addressPtr !== undefined) call.memory.bytes(addressPtr, 20)
  const wanted: ReceiveFlags = { peek: (flags & PEEK) !== 0, waitAll: (flags & WAITALL) !== 0, dontWait: (flags & RECEIVE_DONTWAIT) !== 0 }
  if (file instanceof Socket) {
    const got = await file.recv(call, total, wanted)
    // These calls have no control data: what came with the bytes is let go, as a plain read lets it go.
    if (wanted.peek !== true) got.attached?.drop()
    // On a TCP stream MSG_TRUNC throws the bytes away and answers how many.
    const discard = file instanceof TcpSocket && (flags & TRUE_LENGTH) !== 0
    const written = discard ? got.data.length : call.memory.scatter(iovecs, got.data)
    call.memory.u32(lengthPtr, got.truncated === true && (flags & TRUE_LENGTH) !== 0 ? got.length as number : written)
    call.memory.u16(flagsPtr, got.truncated === true ? TRUNCATED : 0)
    if (addressPtr !== undefined) writeEndpoint(call.memory, addressPtr, file.filetype === SOCKET_STREAM ? undefined : got.from)
    return E.SUCCESS as number
  }
  const data = isLocalSocket(file)
    ? (await file.receive(call, total, wanted)).data
    : await plain(file).read(call, total)
  call.memory.u32(lengthPtr, call.memory.scatter(iovecs, data))
  call.memory.u16(flagsPtr, 0)
  if (addressPtr !== undefined) writeEndpoint(call.memory, addressPtr, undefined)
  return E.SUCCESS as number
}

/** A pipe's end or a standard file, which `send` and `recv` read and write; anything else is no socket. */
function plain (file: OpenFile): OpenFile {
  return file.kind === 'pipe' || file.kind === 'socket' || file.kind === 'stream' ? file : fail('NOTSOCK')
}

async function transmit (call: Call, fd: number, iovsPtr: number, count: number, flags: number, addressPtr: number | undefined, sentPtr: number): Promise<number> {
  const file = openedFile(call, fd)
  const { iovecs, total, all } = buffers(call, iovsPtr, count)
  call.memory.bytes(sentPtr, 4)
  const dontWait = (flags & SEND_DONTWAIT) !== 0
  let send: (data: Uint8Array) => Promise<number>
  if (file instanceof Socket) {
    const to = addressPtr === undefined ? undefined : readEndpoint(call.memory, addressPtr)
    // A datagram is one whole message: one too long to send is refused, never cut to fit.
    if (file.filetype !== SOCKET_STREAM && all > total) fail('MSGSIZE')
    const options: SendFlags = { dontWait, ...(to === undefined || file.filetype === SOCKET_STREAM ? {} : { to }) }
    send = async (data) => await file.send(call, data, options)
  } else {
    if (addressPtr !== undefined) fail('ISCONN')
    send = async (data) => isLocalSocket(file) ? await file.send(call, data, { dontWait }) : await plain(file).write(call, data)
  }
  const stream = file.kind === 'pipe' || file.filetype === SOCKET_STREAM
  const slice = (from: number, to: number): Uint8Array => gatherAt(call, iovecs, from, to - from)
  const sent = stream ? await writeInPieces(total, slice, send) : await send(slice(0, total))
  call.memory.u32(sentPtr, sent)
  return E.SUCCESS as number
}

async function sendFile (call: Call, fd: number, inFd: number, offset: bigint, count: bigint, sentPtr: number): Promise<number> {
  const socket = socketOf(call, fd)
  const source = call.fds.need(inFd).file
  call.memory.bytes(sentPtr, 8)
  if (source.kind === 'directory') failWith(E.ISDIR as number)
  // A file with positions is read from `offset`; a stream from where it is.
  const file = source instanceof Positioned ? source : undefined
  let at = BigInt.asUintN(64, offset)
  if (file !== undefined && at > BigInt(Number.MAX_SAFE_INTEGER)) fail('INVAL')
  let left = BigInt.asUintN(64, count)
  let sent = 0n
  try {
    while (left > 0n) {
      let most = Number(left < 65_536n ? left : 65_536n)
      // What is read from a stream cannot be put back, so no more is read than the socket has room for.
      if (file === undefined) most = Math.min(most, await socket.writableRoom(call))
      const data = file === undefined ? await source.read(call, most) : await file.readAt(Number(at), most)
      if (data.length === 0) break
      let written = 0
      while (written < data.length) {
        const part = await socket.send(call, data.subarray(written), file === undefined ? { whole: true } : {})
        written += part
        at += BigInt(part)
        sent += BigInt(part)
        left -= BigInt(part)
      }
    }
  } catch (error) {
    // What has gone is told rather than the reason it stopped: the program sends the rest again.
    if (sent === 0n || error instanceof Gone) throw error
  }
  // Wasmer leaves the file's own position after the last byte sent.
  if (file !== undefined) await file.seek(at, 0)
  call.memory.u64(sentPtr, sent)
  return E.SUCCESS as number
}

function shutdown (call: Call, fd: number, how: number): number {
  if (how < SHUT_READ || how > (SHUT_READ | SHUT_WRITE)) fail('INVAL')
  const file = openedFile(call, fd)
  const read = (how & SHUT_READ) !== 0
  const write = (how & SHUT_WRITE) !== 0
  if (file instanceof Socket) file.shutdown(read, write)
  else if (isLocalSocket(file)) file.shutdown(read, write)
  else fail('NOTSOCK')
  return E.SUCCESS as number
}

/** WASIX's own joins: IPv4 names the card by an address, IPv6 by its index. */
async function multicast (call: Call, fd: number, group: number, card: number, family: Family, what: 'join' | 'leave'): Promise<number> {
  const socket = socketOf(call, fd)
  if (!(socket instanceof UdpSocket)) fail('NOTSUP')
  const address = addressFromBytes(family, call.memory.bytes(group, family === 4 ? 4 : 16))
  const on = family === 4 ? { on: addressFromBytes(4, call.memory.bytes(card, 4)) } : { index: unsigned(card) }
  await socket.membership({ what, group: address, ...on })
  return E.SUCCESS as number
}

async function resolve (call: Call, hostPtr: number, length: number, _port: number, addressesPtr: number, room: number, countPtr: number): Promise<number> {
  if (unsigned(length) > LONGEST_NAME) fail('INVAL')
  const name = call.memory.string(hostPtr, length)
  const most = Math.min(unsigned(room), 256)
  call.memory.bytes(addressesPtr, most * ADDRESS_SIZE)
  call.memory.bytes(countPtr, 4)
  const found = parseAddress(name) === undefined && name.length === 0 ? fail('INVAL') : await resolveName(familyNet(call.kernel), name)
  const written = found.slice(0, most)
  written.forEach((address, i) => { writeAddress(call.memory, addressesPtr + i * ADDRESS_SIZE, address) })
  call.memory.u32(countPtr, written.length)
  return E.SUCCESS as number
}

export const socketsCalls: CallFamily = {
  sock_open: open,
  sock_bind: async (call, fd: number, addressPtr: number) => {
    const socket = socketOf(call, fd)
    await socket.bind(call, readEndpoint(call.memory, addressPtr))
    return E.SUCCESS as number
  },
  sock_listen: async (call, fd: number, backlog: number) => {
    await socketOf(call, fd).listen(call, unsigned(backlog))
    return E.SUCCESS as number
  },
  sock_accept: async (call, fd: number, flags: number, fdPtr: number) => await accept(call, fd, flags, fdPtr, undefined),
  sock_accept_v2: async (call, fd: number, flags: number, fdPtr: number, addressPtr: number) => await accept(call, fd, flags, fdPtr, addressPtr),
  sock_connect: async (call, fd: number, addressPtr: number) => {
    await socketOf(call, fd).connect(call, readEndpoint(call.memory, addressPtr))
    return E.SUCCESS as number
  },
  sock_recv: async (call, fd: number, iovsPtr: number, count: number, flags: number, lengthPtr: number, flagsPtr: number) =>
    await receive(call, fd, iovsPtr, count, flags, lengthPtr, flagsPtr, undefined),
  sock_recv_from: async (call, fd: number, iovsPtr: number, count: number, flags: number, lengthPtr: number, flagsPtr: number, addressPtr: number) =>
    await receive(call, fd, iovsPtr, count, flags, lengthPtr, flagsPtr, addressPtr),
  sock_send: async (call, fd: number, iovsPtr: number, count: number, flags: number, sentPtr: number) =>
    await transmit(call, fd, iovsPtr, count, flags, undefined, sentPtr),
  sock_send_to: async (call, fd: number, iovsPtr: number, count: number, flags: number, addressPtr: number, sentPtr: number) =>
    await transmit(call, fd, iovsPtr, count, flags, addressPtr, sentPtr),
  sock_send_file: async (call, fd: number, inFd: number, offset: bigint, count: bigint, sentPtr: number) =>
    await sendFile(call, fd, inFd, offset, count, sentPtr),
  sock_shutdown: (call, fd: number, how: number) => shutdown(call, fd, how),
  sock_status: (call, fd: number, statusPtr: number) => {
    call.memory.u8(statusPtr, socketOf(call, fd).status())
    return E.SUCCESS as number
  },
  sock_addr_local: (call, fd: number, addressPtr: number) => {
    writeEndpoint(call.memory, addressPtr, networkSocketOf(call, fd).localEndpoint())
    return E.SUCCESS as number
  },
  sock_addr_peer: (call, fd: number, addressPtr: number) => {
    writeEndpoint(call.memory, addressPtr, networkSocketOf(call, fd).peerEndpoint())
    return E.SUCCESS as number
  },
  sock_get_opt_flag: (call, fd: number, option: number, resultPtr: number) => {
    const socket = socketOf(call, fd)
    if (!isFlagOption(option)) fail('INVAL')
    call.memory.u8(resultPtr, socket.flagValue(option) ? 1 : 0)
    return E.SUCCESS as number
  },
  sock_set_opt_flag: (call, fd: number, option: number, value: number) => {
    const socket = socketOf(call, fd)
    if (!isFlagOption(option) || option === Option.LISTENING || (value !== 0 && value !== 1)) fail('INVAL')
    socket.setFlag(option, value === 1)
    return E.SUCCESS as number
  },
  sock_get_opt_size: (call, fd: number, option: number, resultPtr: number) => {
    const socket = socketOf(call, fd)
    if (!isSizeOption(option) && option !== Option.LAST_ERROR && option !== Option.TYPE && option !== Option.PROTO) fail('INVAL')
    call.memory.bytes(resultPtr, 8)
    call.memory.u64(resultPtr, socket.sizeValue(option))
    return E.SUCCESS as number
  },
  sock_set_opt_size: (call, fd: number, option: number, value: bigint) => {
    const socket = socketOf(call, fd)
    if (!isSizeOption(option)) fail('INVAL')
    socket.options.sizes.set(option, BigInt.asUintN(64, value))
    socket.resized(option)
    return E.SUCCESS as number
  },
  sock_get_opt_time: (call, fd: number, option: number, resultPtr: number) => {
    const socket = socketOf(call, fd)
    if (!isTimeOption(option)) fail('INVAL')
    call.memory.bytes(resultPtr, 16).fill(0)
    const value = socket.options.times.get(option)
    if (value !== undefined) {
      call.memory.u8(resultPtr, 1)
      call.memory.u64(resultPtr + 8, value)
    }
    return E.SUCCESS as number
  },
  sock_set_opt_time: (call, fd: number, option: number, valuePtr: number) => {
    const socket = socketOf(call, fd)
    if (!isTimeOption(option)) fail('INVAL')
    call.memory.bytes(valuePtr, 16)
    const tag = call.memory.readU8(valuePtr)
    if (tag > 1) fail('INVAL')
    if (tag === 1) socket.options.times.set(option, call.memory.readU64(valuePtr + 8))
    else socket.options.times.delete(option)
    return E.SUCCESS as number
  },
  sock_join_multicast_v4: async (call, fd: number, group: number, card: number) => await multicast(call, fd, group, card, 4, 'join'),
  sock_join_multicast_v6: async (call, fd: number, group: number, card: number) => await multicast(call, fd, group, card, 6, 'join'),
  sock_leave_multicast_v4: async (call, fd: number, group: number, card: number) => await multicast(call, fd, group, card, 4, 'leave'),
  sock_leave_multicast_v6: async (call, fd: number, group: number, card: number) => await multicast(call, fd, group, card, 6, 'leave'),
  resolve
}
