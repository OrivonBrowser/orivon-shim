// Sending and receiving, as Linux's sendto, recvfrom, sendmsg, recvmsg, sendmmsg and recvmmsg. `struct msghdr` is name,
// name length, buffers, buffer count, control, control length and flags, four bytes each; `struct mmsghdr` adds the
// count of bytes moved.

import type { Iovec } from '../../../wasi/memory.js'
import { gatherAt, writeInPieces } from '../pieces.js'
import { LIMITS } from '../limits.js'
import type { Call, OpenFile } from '../types.js'
import { bytesOfAddress, familyOf, loopbackAddress, mapped, unmapped } from '../sockets/address.js'
import { Ancillary, credentialsOf } from '../sockets/ancillary.js'
import { ControlWriter, ints, readControl, type Sent } from '../sockets/control.js'
import { E, fail, failWith } from '../sockets/errnos.js'
import { isLoopback, isUnspecified, type IpAddress } from '../../../wasi-p2/addresses.js'
import { localAddresses } from '../sockets/local-addresses.js'
import { flightsOf } from '../sockets/flights.js'
import { EX, MSG, SCM, SOL_SOCKET } from '../sockets/linux-numbers.js'
import { type Address, addressOut, readAddress, writeAddressTo, type AddressOut } from '../sockets/sockaddr.js'
import { IP, IP6, IPO, IPV6, SO } from '../sockets/sockopt.js'
import { NONBLOCK, type Received, type SendFlags, Socket, SOCKET_STREAM } from '../sockets/socket.js'
import { TcpSocket } from '../sockets/tcp.js'
import { UdpSocket } from '../sockets/udp.js'
import { UnixSocket } from '../sockets/unix.js'
import { NetlinkSocket } from '../sockets/netlink.js'
import { familyNet } from '../sockets/family.js'
import type { LinuxCalls } from './linux.js'
import { openedFile } from '../vfs/path-file.js'
import { ownedIovecs } from './files-args.js'

const SIGPIPE = 13
const MSGHDR = 28
const MMSGHDR = 32

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

export function socketAt (call: Call, fd: number): Socket {
  const file = openedFile(call, fd)
  return file instanceof Socket ? file : fail(file.pathOnly === true ? 'BADF' : 'NOTSOCK')
}

interface Message {
  readonly iovecs: Iovec[]
  /** The bytes a call moves at most, and all of them. */
  readonly total: number
  readonly all: number
}

function buffersAt (call: Call, ptr: number, count: number): Message {
  if (count < 0 || count > LIMITS.iovecs) fail('MSGSIZE')
  // Address 0 holds nothing a program owns, though WebAssembly would read it.
  if (ptr === 0 && count > 0) fail('FAULT')
  const iovecs = ownedIovecs(call.memory.iovecs(ptr, count))
  let all = 0
  for (const iov of iovecs) {
    call.memory.bytes(iov.ptr, iov.len)
    all += iov.len
  }
  return { iovecs, total: Math.min(all, LIMITS.transferBytes), all }
}

interface Outgoing {
  readonly buffers: Message
  readonly to: Address | undefined
  readonly control: { readonly ptr: number, readonly length: number }
  readonly flags: number
}

/** Sends one message and answers how many bytes went. */
async function transmit (call: Call, fd: number, out: Outgoing): Promise<number> {
  const socket = socketAt(call, fd)
  const { buffers, flags } = out
  if ((flags & MSG.OOB) !== 0) fail('NOTSUP')
  const stream = socket.filetype === SOCKET_STREAM
  const unix = socket instanceof UnixSocket
  const sent: Sent = readControl(call, out.control.ptr, out.control.length, unix)
  if (!stream && buffers.all > buffers.total) fail('MSGSIZE')
  const dontWait = (flags & MSG.DONTWAIT) !== 0
  const noSignal = (flags & MSG.NOSIGNAL) !== 0
  let options: SendFlags = { dontWait, noSignal, ttl: sent.ttl, tos: sent.tos, more: (flags & MSG.MORE) !== 0 }
  const { to } = out
  if (to !== undefined && to.family !== 'unspec' && !stream) {
    if (to.family === 'inet') {
      if (unix || socket instanceof NetlinkSocket) fail('INVAL')
      if (familyOf(to.endpoint.address) !== socket.family) fail('AFNOSUPPORT')
      options = { ...options, to: to.endpoint }
    } else if (to.family === 'unix') {
      if (!unix) fail('AFNOSUPPORT')
      options = { ...options, toName: to.name }
    } else if (!(socket instanceof NetlinkSocket)) fail('AFNOSUPPORT')
  } else if (to !== undefined && stream && unix) {
    fail((socket as UnixSocket).connected ? 'ISCONN' : 'NOTSUP')
  }
  let attached: Ancillary | undefined
  if (unix && (sent.fds.length > 0 || sent.credentials !== undefined)) {
    const own = credentialsOf(call.process)
    const claimed = sent.credentials
    // Saying to be another process, user or group is for root.
    if (claimed !== undefined && (claimed.pid !== own.pid || claimed.uid !== own.uid || claimed.gid !== own.gid)) fail('PERM')
    const files: OpenFile[] = sent.fds.map((n) => call.fds.need(n).file)
    const flights = flightsOf(call.kernel)
    // As Linux: no more in flight than the sender may have open.
    if (files.length > 0 && flights.count > call.fds.limit) failWith(EX.TOOMANYREFS)
    attached = new Ancillary(claimed ?? own, files, (socket as UnixSocket).name, flights)
    options = { ...options, attached }
  }
  if (sent.segment !== undefined && sent.segment > 0) options = { ...options, segment: sent.segment }
  const send = async (data: Uint8Array): Promise<number> => await socket.send(call, data, options)
  const slice = (from: number, to: number): Uint8Array => gatherAt(call, buffers.iovecs, from, to - from)
  try {
    // A stream goes in pieces, and what travels with it goes with the first.
    // What goes to the page's server is one message whatever its length.
    return stream && buffers.total > 0 && !(unix && (socket as UnixSocket).toPage)
      ? await writeInPieces(buffers.total, slice, async (piece) => {
        const part = await send(piece)
        options = { ...options, attached: undefined }
        return part
      })
      : await send(slice(0, buffers.total))
  } catch (error) {
    if (stream && !unix && !noSignal && (error as { errno?: number }).errno === E.PIPE) call.kernel.sendSignal(call.process, SIGPIPE, call.thread)
    throw error
  }
}

interface Incoming {
  readonly buffers: Message
  readonly name: AddressOut | undefined
  readonly control: { readonly ptr: number, readonly length: number }
  readonly flags: number
}

interface Outcome { readonly bytes: number, readonly flags: number, readonly controlLength: number }

function fromAddress (socket: Socket, got: Received): Address | undefined {
  if (socket instanceof UnixSocket) return got.fromName === undefined || got.fromName.kind === 'unnamed' ? undefined : { family: 'unix', name: got.fromName }
  if (socket instanceof NetlinkSocket) return { family: 'netlink', pid: 0, groups: 0 }
  if (socket.filetype === SOCKET_STREAM) return undefined
  return got.from === undefined ? undefined : { family: 'inet', endpoint: got.from }
}

const has = (socket: Socket, level: number, name: number): boolean => {
  const value = socket.options.kept.get(`${level}:${name}`)
  return typeof value === 'number' && value !== 0
}

/**
 * Where a datagram was sent: for one from outside the bound address, or the first of this computer's that is not loopback.
 * An IPv4 one is itself, whatever the socket's family.
 */
async function sentTo (call: Call, socket: Socket, got: Received): Promise<IpAddress> {
  if (got.packet?.to !== undefined) return unmapped(got.packet.to)
  const local = unmapped(socket.localEndpoint().address)
  if (!isUnspecified(local)) return local
  const from = unmapped(got.from?.address ?? local)
  if (isLoopback(from)) return loopbackAddress(familyOf(from))
  const own = await localAddresses(familyNet(call.kernel))
  return own.find((a) => !isLoopback(a.address) && familyOf(a.address) === familyOf(from))?.address ?? loopbackAddress(familyOf(from))
}

/** What the socket's options ask to be told about what it received, in Linux's order. */
async function writeInfo (call: Call, socket: Socket, got: Received, writer: ControlWriter): Promise<void> {
  const at = got.packet?.at ?? Date.now()
  const stamp = (nano: boolean): Uint8Array => {
    const out = new Uint8Array(16)
    const view = new DataView(out.buffer)
    view.setBigInt64(0, BigInt(Math.floor(at / 1000)), true)
    view.setBigInt64(8, BigInt(Math.floor((at % 1000) * (nano ? 1_000_000 : 1000))), true)
    return out
  }
  if (socket.filetype !== SOCKET_STREAM) {
    if (has(socket, SOL_SOCKET, SO.TIMESTAMPNS)) writer.add(SOL_SOCKET, SO.TIMESTAMPNS, stamp(true))
    else if (has(socket, SOL_SOCKET, SO.TIMESTAMP)) writer.add(SOL_SOCKET, SO.TIMESTAMP, stamp(false))
  }
  if (!(socket instanceof UdpSocket) || got.from === undefined) return
  const { packet } = got
  const six = socket.family === 6
  const wantInfo = six ? has(socket, IPV6, IP6.RECVPKTINFO) : has(socket, IP, IPO.PKTINFO)
  const wantDest = six ? has(socket, IPV6, IP6.ORIGDSTADDR) : has(socket, IP, IPO.ORIGDSTADDR)
  if (wantInfo || wantDest) {
    const sent = await sentTo(call, socket, got)
    const index = isLoopback(sent) ? 1 : 2
    const to = six ? mapped(sent) : sent
    if (wantInfo) {
      // `in_pktinfo` is the card's index, the local address and the header's destination; `in6_pktinfo` the address, then the index.
      if (six) writer.add(IPV6, IP6.PKTINFO, Uint8Array.from([...bytesOfAddress(to), ...ints(index)]))
      else writer.add(IP, IPO.PKTINFO, Uint8Array.from([...ints(index), ...bytesOfAddress(to), ...bytesOfAddress(to)]))
    }
    if (packet?.ttl !== undefined && (six ? has(socket, IPV6, IP6.RECVHOPLIMIT) : has(socket, IP, IPO.RECVTTL))) writer.add(six ? IPV6 : IP, six ? IP6.HOPLIMIT : IPO.TTL, ints(packet.ttl))
    if (packet?.tos !== undefined && (six ? has(socket, IPV6, IP6.RECVTCLASS) : has(socket, IP, IPO.RECVTOS))) writer.add(six ? IPV6 : IP, six ? IP6.TCLASS : IPO.TOS, six ? ints(packet.tos) : Uint8Array.of(packet.tos))
    if (wantDest) {
      const bytes = new Uint8Array(six ? 28 : 16)
      new DataView(bytes.buffer).setUint16(0, six ? 2 : 1, true)
      new DataView(bytes.buffer).setUint16(2, socket.localEndpoint().port)
      bytes.set(bytesOfAddress(to), six ? 8 : 4)
      writer.add(six ? IPV6 : IP, six ? IP6.ORIGDSTADDR : IPO.ORIGDSTADDR, bytes)
    }
    return
  }
  if (packet?.ttl !== undefined && (six ? has(socket, IPV6, IP6.RECVHOPLIMIT) : has(socket, IP, IPO.RECVTTL))) writer.add(six ? IPV6 : IP, six ? IP6.HOPLIMIT : IPO.TTL, ints(packet.ttl))
  if (packet?.tos !== undefined && (six ? has(socket, IPV6, IP6.RECVTCLASS) : has(socket, IP, IPO.RECVTOS))) writer.add(six ? IPV6 : IP, six ? IP6.TCLASS : IPO.TOS, six ? ints(packet.tos) : Uint8Array.of(packet.tos))
}

/** SCM_CREDENTIALS and SCM_RIGHTS: each descriptor that fits is given the program, the rest are let go. */
function writeUnix (call: Call, socket: UnixSocket, got: Received, writer: ControlWriter, cloexec: boolean, peek: boolean): void {
  const attached = got.attached as Ancillary | undefined
  if (attached === undefined) return
  if (socket.wantsCredentials) {
    const { pid, uid, gid } = attached.credentials
    writer.add(SOL_SOCKET, SCM.CREDENTIALS, ints(pid, uid, gid))
  }
  if (attached.files.length > 0) {
    const room = Math.floor(writer.dataRoom / 4)
    const given: number[] = []
    for (const { file } of attached.files.slice(0, room)) {
      try {
        given.push(call.fds.add(file, { closeOnExec: cloexec }))
      } catch {
        break
      }
    }
    if (given.length < attached.files.length) writer.truncated = true
    if (given.length > 0) writer.add(SOL_SOCKET, SCM.RIGHTS, ints(...given))
  }
  if (!peek) attached.drop()
}

/** Receives one message and writes it, its address and its control data. */
async function receive (call: Call, fd: number, inc: Incoming): Promise<Outcome> {
  const socket = socketAt(call, fd)
  const { buffers, flags } = inc
  if ((flags & MSG.ERRQUEUE) !== 0) failWith(E.AGAIN as number)
  if ((flags & MSG.OOB) !== 0) fail('INVAL')
  const peek = (flags & MSG.PEEK) !== 0
  const offset = peek && socket.peekOffset >= 0 ? socket.peekOffset : 0
  const got = await socket.recv(call, buffers.total + offset, {
    peek, dontWait: (flags & MSG.DONTWAIT) !== 0, waitAll: (flags & MSG.WAITALL) !== 0
  })
  const data = got.data.subarray(Math.min(offset, got.data.length), offset + buffers.total)
  if (socket.peekOffset >= 0) socket.peekOffset = peek ? offset + data.length : Math.max(0, socket.peekOffset - data.length)
  const written = socket instanceof TcpSocket && (flags & MSG.TRUNC) !== 0 ? data.length : call.memory.scatter(buffers.iovecs, data)
  const truncated = got.truncated === true
  const writer = new ControlWriter(call, inc.control.ptr, inc.control.length)
  // The files are dropped whether or not there is room to say so.
  if (socket instanceof UnixSocket) writeUnix(call, socket, got, writer, (flags & MSG.CMSG_CLOEXEC) !== 0, peek)
  await writeInfo(call, socket, got, writer)
  if (inc.name !== undefined) {
    const from = fromAddress(socket, got)
    if (from === undefined) call.memory.u32(inc.name.lengthPtr, 0)
    else writeAddressTo(call, inc.name, from)
  }
  // Linux hands MSG_CMSG_CLOEXEC back in msg_flags.
  let out = flags & MSG.CMSG_CLOEXEC
  if (truncated) out |= MSG.TRUNC
  if (writer.truncated) out |= MSG.CTRUNC
  return { bytes: truncated && (flags & MSG.TRUNC) !== 0 ? got.length as number : written, flags: out, controlLength: writer.used }
}

function headerAt (call: Call, ptr: number): { name: number, nameLength: number, iov: number, count: number, control: number, controlLength: number } {
  call.memory.bytes(ptr, MSGHDR)
  const word = (at: number): number => call.memory.readU32(ptr + at)
  return { name: word(0), nameLength: word(4), iov: word(8), count: word(12), control: word(16), controlLength: word(20) }
}

async function sendHeader (call: Call, fd: number, ptr: number, flags: number): Promise<number> {
  const header = headerAt(call, ptr)
  const to = header.name === 0 || header.nameLength === 0 ? undefined : readAddress(call, header.name, header.nameLength)
  return await transmit(call, fd, { buffers: buffersAt(call, header.iov, header.count), to, control: { ptr: header.control, length: header.controlLength }, flags })
}

async function receiveHeader (call: Call, fd: number, ptr: number, flags: number): Promise<number> {
  const header = headerAt(call, ptr)
  if (header.name !== 0 && header.nameLength > 0x7fffffff) fail('INVAL')
  const name = header.name === 0 ? undefined : (call.memory.bytes(header.name, Math.min(header.nameLength, 128)), { ptr: header.name, lengthPtr: ptr + 4 })
  const outcome = await receive(call, fd, { buffers: buffersAt(call, header.iov, header.count), name, control: { ptr: header.control, length: header.controlLength }, flags })
  call.memory.u32(ptr + 20, outcome.controlLength)
  call.memory.u32(ptr + 24, outcome.flags)
  return outcome.bytes
}

/** One buffer, as `send` and `recv` pass it. */
const one = (call: Call, ptr: number, size: number): Message => {
  call.memory.bytes(ptr, size)
  return { iovecs: [{ ptr, len: size }], total: Math.min(size, LIMITS.transferBytes), all: size }
}

export const linuxMessages: LinuxCalls = {
  206: async (call, fd, buffer, size, flags, to, toLength) => {
    // Address 0 is memory to wasm, and no buffer to C.
    if (pointer(buffer) === 0 && pointer(size) !== 0) { socketAt(call, int(fd)); return -E.FAULT }
    const address = pointer(to) === 0 ? undefined : readAddress(call, pointer(to), int(toLength))
    return await transmit(call, int(fd), { buffers: one(call, pointer(buffer), pointer(size)), to: address, control: { ptr: 0, length: 0 }, flags: int(flags) })
  },
  207: async (call, fd, buffer, size, flags, from, fromLength) => {
    const name = addressOut(call, pointer(from), pointer(fromLength))
    return (await receive(call, int(fd), { buffers: one(call, pointer(buffer), pointer(size)), name, control: { ptr: 0, length: 0 }, flags: int(flags) })).bytes
  },
  211: async (call, fd, message, flags) => await sendHeader(call, int(fd), pointer(message), int(flags)),
  212: async (call, fd, message, flags) => await receiveHeader(call, int(fd), pointer(message), int(flags)),
  269: async (call, fd, messages, count, flags) => {
    const n = Math.min(pointer(count), LIMITS.iovecs)
    let done = 0
    try {
      for (; done < n; done++) {
        const at = pointer(messages) + done * MMSGHDR
        call.memory.u32(at + MSGHDR, await sendHeader(call, int(fd), at, int(flags)))
      }
    } catch (error) {
      if (done === 0) throw error
    }
    return done
  },
  243: async (call, fd, messages, count, flags, timeout) => {
    const n = Math.min(pointer(count), LIMITS.iovecs)
    let limit: number | undefined
    if (pointer(timeout) !== 0) {
      const seconds = call.memory.readU64(pointer(timeout))
      const nanos = call.memory.readU32(pointer(timeout) + 8)
      if (BigInt.asIntN(64, seconds) < 0n || nanos >= 1_000_000_000) fail('INVAL')
      limit = performance.now() + Number(seconds) * 1000 + nanos / 1e6
    }
    const socket = socketAt(call, int(fd))
    let done = 0
    let wanted = int(flags)
    try {
      for (; done < n; done++) {
        const at = pointer(messages) + done * MMSGHDR
        call.memory.u32(at + MSGHDR, await receiveHeader(call, int(fd), at, wanted))
        if ((wanted & MSG.WAITFORONE) !== 0) wanted |= MSG.DONTWAIT
        // As on Linux, the time is looked at only between messages.
        if (limit !== undefined && performance.now() >= limit) { done++; break }
        const { error, readable } = socket.readiness()
        // As on Linux, an error that waits behind a message is the next call's: met here, it would be lost.
        if (error !== 0) { done++; break }
        // What would only find that nothing more waits is left out.
        if (((wanted & MSG.DONTWAIT) !== 0 || (socket.flags & NONBLOCK) !== 0) && !readable) { done++; break }
      }
    } catch (error) {
      if (done === 0) throw error
    }
    return done
  }
}

