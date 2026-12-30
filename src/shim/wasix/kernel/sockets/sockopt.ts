// `setsockopt` and `getsockopt` by the levels and names the C library's headers give. Each option either acts, is kept
// and read back because it only tunes what the host cannot, or is answered as Linux answers an ordinary user. The values
// are kept with the socket, so a `dup` and a `fork` see one set, and an accepted connection starts with a copy.

import type { Call } from '../types.js'
import { fail, failWith, E } from './errnos.js'
import { SOL_SOCKET } from './linux-numbers.js'
import { addressFromBytes } from './address.js'
import { Option, DEFAULT_TTL, MULTICAST_CARD } from './options.js'
import { groupReq, mreq, mreq6, mreqSource } from './sockopt-groups.js'
import type { Change } from './udp-groups.js'
import type { Socket } from './socket.js'
import { TcpSocket } from './tcp.js'
import { UdpSocket } from './udp.js'
import { UnixSocket } from './unix.js'
import { NetlinkSocket } from './netlink.js'

export const IP = 0
export const TCP = 6
export const UDP = 17
export const IPV6 = 41
const ICMPV6 = 58
/** The sysroot's ENODATA, which preview1 has no number for. */
const ENODATA = 217

/** 0x10000 plus Linux's number, as `sys/socket.h` numbers what WASIX has none for. */
const L = (linux: number): number => 0x10000 + linux

export const SO = {
  REUSEPORT: Option.REUSE_PORT, REUSEADDR: Option.REUSE_ADDR, DONTROUTE: Option.DONT_ROUTE, BROADCAST: Option.BROADCAST,
  ACCEPTCONN: Option.LISTENING, ERROR: Option.LAST_ERROR, KEEPALIVE: Option.KEEP_ALIVE, LINGER: Option.LINGER,
  OOBINLINE: Option.OOB_INLINE, RCVBUF: Option.RECV_BUF_SIZE, SNDBUF: Option.SEND_BUF_SIZE, RCVLOWAT: Option.RECV_LOWAT,
  SNDLOWAT: Option.SEND_LOWAT, RCVTIMEO: Option.RECV_TIMEOUT, SNDTIMEO: Option.SEND_TIMEOUT, CONNTIMEO: Option.CONNECT_TIMEOUT,
  ACCPTIMEO: Option.ACCEPT_TIMEOUT, TYPE: Option.TYPE, PROTOCOL: Option.PROTO,
  DEBUG: L(1), NO_CHECK: L(11), PRIORITY: L(12), BSDCOMPAT: L(14), PASSCRED: L(16), PEERCRED: L(17), BINDTODEVICE: L(25),
  ATTACH_FILTER: L(26), DETACH_FILTER: L(27), PEERNAME: L(28), TIMESTAMP: L(29), PEERSEC: L(31), SNDBUFFORCE: L(32),
  RCVBUFFORCE: L(33), PASSSEC: L(34), TIMESTAMPNS: L(35), MARK: L(36), TIMESTAMPING: L(37), DOMAIN: L(39), RXQ_OVFL: L(40),
  WIFI_STATUS: L(41), PEEK_OFF: L(42), NOFCS: L(43), LOCK_FILTER: L(44), SELECT_ERR_QUEUE: L(45), BUSY_POLL: L(46),
  MAX_PACING_RATE: L(47), BPF_EXTENSIONS: L(48), INCOMING_CPU: L(49), ATTACH_BPF: L(50), ATTACH_REUSEPORT_CBPF: L(51),
  ATTACH_REUSEPORT_EBPF: L(52), CNX_ADVICE: L(53), MEMINFO: L(55), INCOMING_NAPI_ID: L(56), COOKIE: L(57), PEERGROUPS: L(59),
  ZEROCOPY: L(60), TXTIME: L(61), BINDTOIFINDEX: L(62), DETACH_REUSEPORT_BPF: L(68)
} as const

export const IPO = {
  TOS: 1, TTL: 2, HDRINCL: 3, OPTIONS: 4, ROUTER_ALERT: 5, RECVOPTS: 6, RETOPTS: 7, PKTINFO: 8, MTU_DISCOVER: 10, RECVERR: 11,
  RECVTTL: 12, RECVTOS: 13, MTU: 14, FREEBIND: 15, PASSSEC: 18, TRANSPARENT: 19, ORIGDSTADDR: 20, MINTTL: 21, NODEFRAG: 22,
  CHECKSUM: 23, BIND_ADDRESS_NO_PORT: 24, RECVFRAGSIZE: 25, RECVERR_RFC4884: 26, MULTICAST_IF: 32, MULTICAST_TTL: 33,
  MULTICAST_LOOP: 34, ADD_MEMBERSHIP: 35, DROP_MEMBERSHIP: 36, UNBLOCK_SOURCE: 37, BLOCK_SOURCE: 38, ADD_SOURCE_MEMBERSHIP: 39,
  DROP_SOURCE_MEMBERSHIP: 40, MSFILTER: 41, MULTICAST_ALL: 49, UNICAST_IF: 50
} as const

const IPSEC_POLICY = 16
const XFRM_POLICY = 17

export const IP6 = {
  ADDRFORM: 1, PKTINFO_2292: 2, CHECKSUM: 7, NEXTHOP: 9, UNICAST_HOPS: 16, MULTICAST_IF: 17, MULTICAST_HOPS: 18, MULTICAST_LOOP: 19,
  JOIN_GROUP: 20, LEAVE_GROUP: 21, ROUTER_ALERT: 22, MTU_DISCOVER: 23, MTU: 24, RECVERR: 25, V6ONLY: 26, HDRINCL: 36,
  RECVPKTINFO: 49, PKTINFO: 50, RECVHOPLIMIT: 51, HOPLIMIT: 52, RECVHOPOPTS: 53, RECVRTHDR: 56, RECVDSTOPTS: 58, RECVPATHMTU: 60,
  PATHMTU: 61, DONTFRAG: 62, RECVTCLASS: 66, TCLASS: 67, AUTOFLOWLABEL: 70, ADDR_PREFERENCES: 72, MINHOPCOUNT: 73,
  ORIGDSTADDR: 74, TRANSPARENT: 75, UNICAST_IF: 76, RECVFRAGSIZE: 77, FREEBIND: 78,
  MULTICAST_ALL: 29, ROUTER_ALERT_ISOLATE: 30, IPSEC_POLICY: 34, XFRM_POLICY: 35, HOPOPTS: 54, RTHDRDSTOPTS: 55, RTHDR: 57, DSTOPTS: 59
} as const

const IP6_2292: readonly number[] = [2, 3, 4, 5, 8]

export const TCPO = {
  NODELAY: 1, MAXSEG: 2, CORK: 3, KEEPIDLE: 4, KEEPINTVL: 5, KEEPCNT: 6, SYNCNT: 7, LINGER2: 8, DEFER_ACCEPT: 9,
  WINDOW_CLAMP: 10, INFO: 11, QUICKACK: 12, CONGESTION: 13, THIN_LINEAR_TIMEOUTS: 16, THIN_DUPACK: 17, USER_TIMEOUT: 18,
  REPAIR: 19, REPAIR_QUEUE: 20, QUEUE_SEQ: 21, FASTOPEN: 23, TIMESTAMP: 24, NOTSENT_LOWAT: 25, CC_INFO: 26, SAVE_SYN: 27, SAVED_SYN: 28, FASTOPEN_CONNECT: 30,
  ULP: 31, FASTOPEN_KEY: 33, FASTOPEN_NO_COOKIE: 34, ZEROCOPY_RECEIVE: 35, INQ: 36, TX_DELAY: 37
} as const

export const UDPO = { CORK: 1, ENCAP: 100, NO_CHECK6_TX: 101, NO_CHECK6_RX: 102, SEGMENT: 103, GRO: 104 } as const

/** Linux's `net.core.[rw]mem_max` and the least a buffer becomes; setting doubles. */
const MOST_ASKED = 2 * 1024 * 1024
const LEAST_RCV = 2304
const LEAST_SND = 4608
/** What `net.ipv4.tcp_[rw]mem` and `net.core.[rw]mem_default` start a socket with. */
const DEFAULTS = { tcpReceive: 131072, tcpSend: 16384, other: 212992 } as const

/** One kind of socket, as an option distinguishes them. */
export type Kind = 'tcp' | 'udp' | 'unix' | 'netlink'
export function kindOf (socket: Socket): Kind {
  return socket instanceof TcpSocket ? 'tcp' : socket instanceof UdpSocket ? 'udp' : socket instanceof UnixSocket ? 'unix' : socket instanceof NetlinkSocket ? 'netlink' : fail('NOTSOCK')
}

/** A value an option holds: an int, or the bytes of a structure or a string. */
type Kept = number | Uint8Array

export interface Setting {
  readonly call: Call
  readonly socket: Socket
  readonly kind: Kind
  /** The bytes the program passed. */
  readonly bytes: Uint8Array
  /** Their first four as an int; IP levels also take one byte. */
  readonly int: () => number
}

export interface Getting {
  readonly socket: Socket
  readonly kind: Kind
  /** The room the program gave. */
  readonly room: number
}

interface Entry {
  readonly get?: ((at: Getting) => Kept) | undefined
  readonly set?: ((at: Setting) => void | Promise<void>) | undefined
  /** Which kinds of socket have it; the rest answer `elsewhere`. */
  readonly kinds?: readonly Kind[]
  readonly elsewhere?: keyof typeof E
  /** An IPv6 option that takes a value too short to be an int, and reads it as 0. */
  readonly lenient?: boolean
}

const key = (level: number, name: number): string => `${level}:${name}`

const keptInt = (socket: Socket, level: number, name: number, otherwise: number): number => {
  const value = socket.options.kept.get(key(level, name))
  return typeof value === 'number' ? value : otherwise
}

interface Rules {
  /** What is read before a set. */
  readonly start?: number | ((kind: Kind) => number)
  /** A set stores whether the value is nonzero. */
  readonly flag?: boolean
  readonly least?: number
  readonly most?: number
  /** Reads back as this once set. */
  readonly reads?: (value: number, kind: Kind) => number
}

/** An int kept and read back. */
function int (level: number, name: number, rules: Rules = {}, more: Partial<Entry> = {}): [string, Entry] {
  const start = (kind: Kind): number => typeof rules.start === 'function' ? rules.start(kind) : rules.start ?? 0
  return [key(level, name), {
    get: ({ socket, kind }) => keptInt(socket, level, name, start(kind)),
    set: ({ socket, kind, int }) => {
      let value = int()
      if (rules.flag === true) value = value === 0 ? 0 : 1
      else if (value < (rules.least ?? -0x80000000) || value > (rules.most ?? 0x7fffffff)) fail('INVAL')
      socket.options.kept.set(key(level, name), rules.reads === undefined ? value : rules.reads(value, kind))
    },
    ...more
  }]
}

const flag = (level: number, name: number, more: Partial<Entry> = {}, start = 0): [string, Entry] => int(level, name, { flag: true, start }, more)
/** The two are one switch on Linux, set to the one asked last: the other reads 0, and turning either off turns both off. */
function stampKind (name: number, other: number): [string, Entry] {
  const [id, entry] = unstamped(flag(SOL_SOCKET, name))
  return [id, { ...entry, set: (asked) => { entry.set?.(asked); asked.socket.options.kept.delete(key(SOL_SOCKET, other)) } }]
}
let saidUnstamped = false
/** A timestamp option is kept and no message carries a time: said once to whoever turns one on. */
function unstamped ([name, entry]: [string, Entry]): [string, Entry] {
  return [name, {
    ...entry,
    set: (asked) => {
      entry.set?.(asked)
      if (saidUnstamped || asked.int() === 0) return
      saidUnstamped = true
      console.warn('orivon WASIX host: the socket keeps the timestamp option, but no received or sent message carries a time')
    }
  }]
}
/** A switch Linux takes as 0 or 1 and refuses any other value of. */
function strict (level: number, name: number, more: Partial<Entry> = {}, start = 0): [string, Entry] {
  return int(level, name, { least: 0, most: 1, start }, more)
}
/** One of WASIX's flags, which the socket underneath may act on. */
function wasiFlag (level: number, name: number, option: number, more: Partial<Entry> = {}): [string, Entry] {
  return [key(level, name), {
    get: ({ socket }) => socket.options.flag(option) ? 1 : 0,
    set: ({ socket, int }) => { socket.setFlag(option, int() !== 0) },
    ...more
  }]
}
/** Read only: a set is ENOPROTOOPT. */
const read = (level: number, name: number, get: (at: Getting) => Kept, more: Partial<Entry> = {}): [string, Entry] => [key(level, name), { get, ...more }]
/** A set that an ordinary user may not make, whatever the value. */
const refused = (level: number, name: number, errno: keyof typeof E, more: Partial<Entry> = {}): [string, Entry] =>
  [key(level, name), { get: () => 0, set: () => { fail(errno) }, ...more }]
/** A switch an ordinary user may leave off and not turn on. */
const offOnly = (level: number, name: number, errno: keyof typeof E, more: Partial<Entry> = {}): [string, Entry] =>
  [key(level, name), { get: () => 0, set: ({ int }) => { if (int() !== 0) fail(errno) }, ...more }]

function buffer (name: number, receive: boolean): [string, Entry] {
  const size = receive ? Option.RECV_BUF_SIZE : Option.SEND_BUF_SIZE
  return [key(SOL_SOCKET, name), {
    get: ({ socket, kind }) => keptInt(socket, SOL_SOCKET, name, kind === 'tcp' ? (receive ? DEFAULTS.tcpReceive : DEFAULTS.tcpSend) : DEFAULTS.other),
    set: ({ socket, int }) => {
      const value = Math.max(receive ? LEAST_RCV : LEAST_SND, 2 * Math.min(int() >>> 0, MOST_ASKED))
      socket.options.kept.set(key(SOL_SOCKET, name), value)
      socket.options.sizes.set(size, BigInt(value))
      socket.resized(size)
    }
  }]
}

function time (name: number): [string, Entry] {
  return [key(SOL_SOCKET, name), {
    get: ({ socket }) => {
      const ns = socket.options.times.get(name) ?? 0n
      const out = new Uint8Array(16)
      const view = new DataView(out.buffer)
      view.setBigInt64(0, ns / 1_000_000_000n, true)
      view.setBigInt64(8, (ns % 1_000_000_000n) / 1000n, true)
      return out
    },
    set: ({ socket, bytes }) => {
      if (bytes.length < 16) fail('INVAL')
      const view = new DataView(bytes.buffer, bytes.byteOffset, 16)
      const seconds = view.getBigInt64(0, true)
      const micro = view.getBigInt64(8, true)
      if (micro < 0n || micro >= 1_000_000n) failWith(E.DOM as number)
      // A negative time is none, as Linux takes it.
      const ns = seconds < 0n ? 0n : seconds * 1_000_000_000n + micro * 1000n
      if (ns === 0n) socket.options.times.delete(name)
      else socket.options.times.set(name, ns)
    }
  }]
}

const udpOnly = { kinds: ['udp'] as const }
const tcpOnly = { kinds: ['tcp'] as const }
const inet: Partial<Entry> = { kinds: ['tcp', 'udp'], elsewhere: 'NOTSUP' }
const credOnly = { kinds: ['unix', 'netlink'] as const, elsewhere: 'NOTSUP' as const }

let cookies = 0n
const cookieOf = new WeakMap<Socket, bigint>()

function u64 (value: bigint): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, value, true)
  return out
}
function words (values: readonly number[]): Uint8Array {
  return new Uint8Array(Int32Array.from(values).buffer)
}

/** `struct tcp_info`, as far as the host knows anything of it. */
function tcpInfo (socket: TcpSocket): Uint8Array {
  const out = new Uint8Array(232)
  const view = new DataView(out.buffer)
  const state = socket.tcpState()
  out[0] = state
  if (socket.madeConnection) {
    const rtt = Math.max(1, Math.round(socket.connectMs * 1000))
    view.setUint32(8, 200_000, true) // tcpi_rto
    view.setUint32(68, rtt, true) // tcpi_rtt
    view.setUint32(72, rtt >>> 1, true) // tcpi_rttvar
    view.setUint32(148, rtt, true) // tcpi_min_rtt
    view.setUint32(80, 10, true) // tcpi_snd_cwnd
    view.setUint32(16, 1448, true) // tcpi_snd_mss
    view.setUint32(20, 1448, true) // tcpi_rcv_mss
  }
  return out
}

const CONGESTION = ['cubic', 'reno', 'bbr']

const SOCKET_ENTRIES: ReadonlyArray<[string, Entry]> = [
  read(SOL_SOCKET, SO.ACCEPTCONN, ({ socket }) => socket.isListening() ? 1 : 0),
  wasiFlag(SOL_SOCKET, SO.BROADCAST, Option.BROADCAST),
  wasiFlag(SOL_SOCKET, SO.DONTROUTE, Option.DONT_ROUTE),
  wasiFlag(SOL_SOCKET, SO.KEEPALIVE, Option.KEEP_ALIVE),
  wasiFlag(SOL_SOCKET, SO.OOBINLINE, Option.OOB_INLINE),
  wasiFlag(SOL_SOCKET, SO.REUSEADDR, Option.REUSE_ADDR),
  [key(SOL_SOCKET, SO.REUSEPORT), {
    get: ({ socket }) => socket.options.flag(Option.REUSE_PORT) ? 1 : 0,
    set: ({ socket, kind, int }) => {
      if (kind === 'unix' && int() !== 0) fail('NOTSUP')
      socket.setFlag(Option.REUSE_PORT, int() !== 0)
    }
  }],
  [key(SOL_SOCKET, SO.BSDCOMPAT), { get: () => 0, set: () => {} }],
  offOnly(SOL_SOCKET, SO.DEBUG, 'ACCES'),
  refused(SOL_SOCKET, SO.MARK, 'PERM'),
  [key(SOL_SOCKET, SO.SNDBUFFORCE), { set: () => { fail('PERM') } }],
  [key(SOL_SOCKET, SO.RCVBUFFORCE), { set: () => { fail('PERM') } }],
  read(SOL_SOCKET, SO.DOMAIN, ({ socket }) => socket.family === 'unix' ? 3 : socket.family === 6 ? 2 : socket.family === 4 ? 1 : 16),
  read(SOL_SOCKET, SO.TYPE, ({ socket, kind }) => kind === 'tcp' ? 1 : kind === 'udp' ? 2 : (socket as UnixSocket).sockType),
  read(SOL_SOCKET, SO.PROTOCOL, ({ socket, kind }) => kind === 'tcp' ? TCP : kind === 'udp' ? UDP : kind === 'netlink' ? (socket as NetlinkSocket).protocol : 0),
  [key(SOL_SOCKET, SO.ERROR), { get: ({ socket }) => Number(socket.sizeValue(Option.LAST_ERROR)) }],
  flag(SOL_SOCKET, SO.NO_CHECK),
  int(SOL_SOCKET, SO.PRIORITY),
  int(SOL_SOCKET, SO.BUSY_POLL, { least: 0 }),
  flag(SOL_SOCKET, SO.RXQ_OVFL),
  flag(SOL_SOCKET, SO.SELECT_ERR_QUEUE),
  flag(SOL_SOCKET, SO.WIFI_STATUS),
  flag(SOL_SOCKET, SO.NOFCS),
  flag(SOL_SOCKET, SO.LOCK_FILTER),
  stampKind(SO.TIMESTAMP, SO.TIMESTAMPNS),
  stampKind(SO.TIMESTAMPNS, SO.TIMESTAMP),
  // `struct so_timestamping`: the flags, then a clock index nothing here has.
  unstamped([key(SOL_SOCKET, SO.TIMESTAMPING), {
    get: ({ socket }) => words([keptInt(socket, SOL_SOCKET, SO.TIMESTAMPING, 0), 0]),
    set: ({ socket, int }) => { socket.options.kept.set(key(SOL_SOCKET, SO.TIMESTAMPING), int()) }
  }]),
  [key(SOL_SOCKET, SO.ZEROCOPY), {
    get: ({ socket }) => keptInt(socket, SOL_SOCKET, SO.ZEROCOPY, 0),
    set: ({ socket, kind, int }) => {
      if (kind === 'unix') fail('NOTSUP')
      socket.options.kept.set(key(SOL_SOCKET, SO.ZEROCOPY), int() === 0 ? 0 : 1)
    }
  }],
  [key(SOL_SOCKET, SO.PASSCRED), { kinds: credOnly.kinds, elsewhere: 'NOTSUP', get: flag(SOL_SOCKET, SO.PASSCRED)[1].get, set: flag(SOL_SOCKET, SO.PASSCRED)[1].set }],
  [key(SOL_SOCKET, SO.PASSSEC), { kinds: credOnly.kinds, elsewhere: 'NOTSUP', get: flag(SOL_SOCKET, SO.PASSSEC)[1].get, set: flag(SOL_SOCKET, SO.PASSSEC)[1].set }],
  [key(SOL_SOCKET, SO.MAX_PACING_RATE), {
    get: ({ socket }) => {
      const value = socket.options.kept.get(key(SOL_SOCKET, SO.MAX_PACING_RATE))
      return value instanceof Uint8Array ? value : u64(0xffffffffffffffffn)
    },
    set: ({ socket, int }) => { socket.options.kept.set(key(SOL_SOCKET, SO.MAX_PACING_RATE), u64(BigInt(int() >>> 0))) }
  }],
  // `struct sock_txtime`. Pacing by the monotonic clock is an ordinary user's, and nothing is paced, as with no `fq` queue.
  [key(SOL_SOCKET, SO.TXTIME), {
    get: ({ socket }) => socket.options.kept.get(key(SOL_SOCKET, SO.TXTIME)) ?? new Uint8Array(8),
    set: ({ socket, bytes }) => {
      if (bytes.length !== 8) fail('INVAL')
      const view = new DataView(bytes.buffer, bytes.byteOffset, 8)
      if (view.getInt32(0, true) !== 1) fail('PERM')
      socket.options.kept.set(key(SOL_SOCKET, SO.TXTIME), bytes.slice())
    }
  }],
  [key(SOL_SOCKET, SO.CNX_ADVICE), { set: () => {} }],
  read(SOL_SOCKET, SO.BPF_EXTENSIONS, () => 64),
  // Read, this number is SO_GET_FILTER: no filter is attached. A `struct sock_fprog` is refused as by a kernel without filters.
  [key(SOL_SOCKET, SO.ATTACH_FILTER), { get: () => new Uint8Array(0), set: ({ bytes }) => { fail(bytes.length < 8 ? 'INVAL' : 'NOPROTOOPT') } }],
  [key(SOL_SOCKET, SO.ATTACH_BPF), { set: () => { fail('PERM') } }],
  [key(SOL_SOCKET, SO.ATTACH_REUSEPORT_CBPF), { set: () => { fail('NOPROTOOPT') } }],
  [key(SOL_SOCKET, SO.ATTACH_REUSEPORT_EBPF), { set: () => { fail('PERM') } }],
  [key(SOL_SOCKET, SO.DETACH_FILTER), { set: () => { fail('NOENT') } }],
  [key(SOL_SOCKET, SO.DETACH_REUSEPORT_BPF), { set: () => { fail('NOENT') } }],
  int(SOL_SOCKET, SO.INCOMING_CPU, { start: -1 }),
  read(SOL_SOCKET, SO.INCOMING_NAPI_ID, () => 0),
  read(SOL_SOCKET, SO.COOKIE, ({ socket }) => {
    let cookie = cookieOf.get(socket)
    if (cookie === undefined) cookieOf.set(socket, cookie = ++cookies)
    return u64(cookie)
  }),
  read(SOL_SOCKET, SO.MEMINFO, ({ socket }) => {
    const { readable, available } = socket.readiness()
    const receive = Number(socket.options.sizes.get(Option.RECV_BUF_SIZE) ?? 0n)
    const send = Number(socket.options.sizes.get(Option.SEND_BUF_SIZE) ?? 0n)
    return words([readable ? available : 0, receive, 0, send, 0, 0, 0, 0, 0])
  }),
  [key(SOL_SOCKET, SO.PEEK_OFF), {
    kinds: ['tcp', 'udp', 'unix'],
    get: ({ socket }) => socket.peekOffset,
    set: ({ socket, int }) => { socket.peekOffset = Math.max(-1, int()) }
  }],
  // The two name one device, by its name and by its index: either reads what the other set. An ordinary user sets it once.
  [key(SOL_SOCKET, SO.BINDTODEVICE), {
    get: ({ socket }) => new TextEncoder().encode(['', 'lo\0', 'eth0\0'][socket.options.device]),
    set: ({ socket, bytes }) => {
      const end = bytes.indexOf(0)
      const name = new TextDecoder().decode(end === -1 ? bytes : bytes.subarray(0, end))
      if (name !== '' && name !== 'lo' && name !== 'eth0') fail('NODEV')
      if (socket.options.device !== 0) fail('PERM')
      socket.options.device = name === '' ? 0 : name === 'lo' ? 1 : 2
    }
  }],
  [key(SOL_SOCKET, SO.BINDTOIFINDEX), {
    get: ({ socket }) => socket.options.device,
    set: ({ socket, int }) => {
      const index = int()
      if (socket.options.device !== 0) fail('PERM')
      if (index < 0 || index > 2) fail('INVAL')
      socket.options.device = index
    }
  }],
  [key(SOL_SOCKET, SO.LINGER), {
    get: ({ socket }) => {
      const ns = socket.options.times.get(Option.LINGER)
      return words([ns === undefined ? 0 : 1, Number((ns ?? 0n) / 1_000_000_000n)])
    },
    set: ({ socket, bytes }) => {
      if (bytes.length < 8) fail('INVAL')
      const view = new DataView(bytes.buffer, bytes.byteOffset, 8)
      if (view.getInt32(0, true) === 0) socket.options.times.delete(Option.LINGER)
      else socket.options.times.set(Option.LINGER, BigInt(Math.max(0, view.getInt32(4, true))) * 1_000_000_000n)
    }
  }],
  int(SOL_SOCKET, SO.RCVLOWAT, {
    start: 1,
    reads: (value) => value === 0 ? 1 : value < 0 ? 0x7fffffff : value
  }, {
    set: ({ socket, int }) => {
      const asked = int()
      const value = asked === 0 ? 1 : asked < 0 ? 0x7fffffff : asked
      socket.options.kept.set(key(SOL_SOCKET, SO.RCVLOWAT), value)
      socket.options.sizes.set(Option.RECV_LOWAT, BigInt(value))
      socket.resized(Option.RECV_LOWAT)
    }
  }),
  read(SOL_SOCKET, SO.SNDLOWAT, () => 1),
  buffer(SO.RCVBUF, true),
  buffer(SO.SNDBUF, false),
  time(SO.RCVTIMEO),
  time(SO.SNDTIMEO),
  time(SO.CONNTIMEO),
  time(SO.ACCPTIMEO),
  // Filled by the call layer, which knows the socket's other end.
  read(SOL_SOCKET, SO.PEERCRED, ({ socket, kind }) => {
    const peer = kind === 'unix' ? (socket as UnixSocket).peerCredentials : undefined
    return words(peer === undefined ? [0, -1, -1] : [peer.pid, peer.uid, peer.gid])
  }),
  read(SOL_SOCKET, SO.PEERGROUPS, ({ kind }) => kind === 'unix' ? new Uint8Array(0) : failWith(ENODATA))
]

/** `IP_OPTIONS` as Linux takes them: a whole list, each but the end and the no-op with a length that fits, and nothing after the end. */
function ipOptions (bytes: Uint8Array): Uint8Array {
  if (bytes.length > 40) fail('INVAL')
  const out = new Uint8Array((bytes.length + 3) & ~3)
  for (let at = 0; at < bytes.length;) {
    const type = bytes[at] as number
    if (type === 0) break
    const size = type === 1 ? 1 : bytes[at + 1] ?? 0
    if ((type !== 1 && size < 2) || at + size > bytes.length) fail('INVAL')
    out.set(bytes.subarray(at, at + size), at)
    at += size
  }
  return out
}

/** An IP-level option only a socket over IP has. */
const ip = (name: number, rules: Rules = {}, more: Partial<Entry> = {}): [string, Entry] => int(IP, name, rules, { ...inet, ...more })
const ipFlag = (name: number, start = 0): [string, Entry] => ip(name, { flag: true, start })
/** The card to send by, as its index in network order: 0 for any, or one of the two there are. Kept; nothing is sent by it. */
function unicastInterface (level: number, name: number): [string, Entry] {
  return int(level, name, {}, {
    ...inet,
    set: ({ socket, int, bytes }) => {
      if (bytes.length !== 4) fail('INVAL')
      const value = int()
      if (value !== 0 && value !== 1 << 24 && value !== 2 << 24) fail('ADDRNOTAVAIL')
      socket.options.kept.set(key(level, name), value)
    }
  })
}

/**
 * RFC 5014's source address preferences. Linux keeps the temporary, public and care-of bits and reads the others as
 * their opposites: neither of the first two is 0x100 (the system's default), no care-of address is 0x400 (home).
 */
function addressPreferences (): [string, Entry] {
  const at = key(IPV6, IP6.ADDR_PREFERENCES)
  return [at, {
    ...inet,
    get: ({ socket }) => {
      const kept = keptInt(socket, IPV6, IP6.ADDR_PREFERENCES, 0)
      return ((kept & 3) === 0 ? 0x100 : kept & 3) | ((kept & 4) === 0 ? 0x400 : 4)
    },
    set: ({ socket, int }) => {
      const asked = int()
      if ((asked & 3) === 3 || (asked & 0x404) === 0x404) fail('INVAL')
      let kept = asked & 3
      kept |= (asked & 0x404) === 0 ? keptInt(socket, IPV6, IP6.ADDR_PREFERENCES, 0) & 4 : asked & 4
      socket.options.kept.set(at, kept)
    }
  }]
}

function hops (level: number, name: number): [string, Entry] {
  return [key(level, name), {
    ...inet,
    get: ({ socket }) => Number(socket.options.sizes.get(Option.TTL) ?? DEFAULT_TTL),
    set: ({ socket, int }) => {
      let value = int()
      if (value === -1) value = Number(DEFAULT_TTL)
      if (value < (level === IP ? 1 : 0) || value > 255) fail('INVAL')
      socket.options.sizes.set(Option.TTL, BigInt(value))
    }
  }]
}

function multicastTtl (level: number, name: number): [string, Entry] {
  return [key(level, name), {
    ...inet,
    get: ({ socket }) => Number(socket.options.sizes.get(Option.MULTICAST_TTL_V4) ?? 1n),
    set: ({ socket, kind, int }) => {
      if (kind === 'tcp' && level === IPV6) fail('NOPROTOOPT')
      let value = int()
      if (value === -1) value = 1
      if (kind === 'tcp' || value < 0 || value > 255) fail('INVAL')
      socket.options.sizes.set(Option.MULTICAST_TTL_V4, BigInt(value))
    }
  }]
}

function loop (level: number, name: number, option: number): [string, Entry] {
  return [key(level, name), {
    ...inet,
    get: ({ socket }) => socket.options.flag(option) ? 1 : 0,
    set: ({ socket, int }) => { socket.setFlag(option, int() !== 0) }
  }]
}

/** A membership (groups.ts, udp-groups.ts); a stream has none. */
const member = (level: number, name: number, read: (bytes: Uint8Array) => Change): [string, Entry] => [key(level, name), {
  ...inet,
  set: async ({ socket, kind, bytes }) => {
    if (kind !== 'udp') fail('PROTO')
    await (socket as UdpSocket).membership(read(bytes))
  }
}]

/** `IP_MULTICAST_IF`: an `in_addr`, `ip_mreq` or `ip_mreqn`, of which the card's address is kept and read back. */
function multicastIf (): [string, Entry] {
  return [key(IP, IPO.MULTICAST_IF), {
    ...inet,
    get: ({ socket }) => socket.options.kept.get(key(IP, IPO.MULTICAST_IF)) ?? new Uint8Array(4),
    set: async ({ socket, kind, bytes }) => {
      if (kind === 'tcp' || bytes.length < 4) fail('INVAL')
      const address = bytes.length >= 8 ? bytes.slice(4, 8) : bytes.slice(0, 4)
      // An `ip_mreqn` with an index names the card by it, whatever its address says; the address alone is what reads back.
      const index = bytes.length >= 12 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, true) : 0
      if (index !== 0) {
        socket.options.kept.set(MULTICAST_CARD, await (socket as UdpSocket).cardAddress(index) ?? fail('ADDRNOTAVAIL'))
      } else {
        if (address.some((b) => b !== 0) && !await (socket as UdpSocket).isOwn(addressFromBytes(4, address))) fail('ADDRNOTAVAIL')
        socket.options.kept.delete(MULTICAST_CARD)
      }
      socket.options.kept.set(key(IP, IPO.MULTICAST_IF), address)
    }
  }]
}

/** MCAST_JOIN_GROUP and its kind, the same at both levels. */
const protocolIndependent = (level: number): Array<[string, Entry]> => [
  member(level, 42, (b) => groupReq('join', b, false)), member(level, 45, (b) => groupReq('leave', b, false)),
  member(level, 46, (b) => groupReq('join', b, true)), member(level, 47, (b) => groupReq('leave', b, true)),
  member(level, 43, (b) => groupReq('block', b, true)), member(level, 44, (b) => groupReq('unblock', b, true))
]

function bytesOption (level: number, name: number, empty: () => Uint8Array, check: (bytes: Uint8Array, kind: Kind) => Uint8Array): [string, Entry] {
  return [key(level, name), {
    ...inet,
    get: ({ socket }) => socket.options.kept.get(key(level, name)) ?? empty(),
    set: ({ socket, kind, bytes }) => { socket.options.kept.set(key(level, name), check(bytes.slice(), kind)) }
  }]
}

const IP_ENTRIES: ReadonlyArray<[string, Entry]> = [
  [key(IP, IPO.TOS), {
    ...inet,
    get: ({ socket }) => keptInt(socket, IP, IPO.TOS, 0),
    // The two low bits are congestion notice, which TCP keeps for itself.
    set: ({ socket, kind, int }) => { socket.options.kept.set(key(IP, IPO.TOS), kind === 'tcp' ? int() & 0xfc : int() & 0xff) }
  }],
  hops(IP, IPO.TTL),
  refused(IP, IPO.HDRINCL, 'NOPROTOOPT', inet),
  ipFlag(IPO.RECVOPTS), ipFlag(IPO.RETOPTS), ipFlag(IPO.PKTINFO), ipFlag(IPO.RECVERR), ipFlag(IPO.RECVTTL), ipFlag(IPO.RECVTOS),
  ipFlag(IPO.FREEBIND), ipFlag(IPO.PASSSEC), ipFlag(IPO.ORIGDSTADDR), ipFlag(IPO.CHECKSUM), ipFlag(IPO.BIND_ADDRESS_NO_PORT),
  strict(IP, IPO.RECVERR_RFC4884, inet),
  ip(IPO.MINTTL, { least: 0, most: 255 }),
  ip(IPO.MTU_DISCOVER, { start: 1, least: 0, most: 5 }),
  ip(IPO.RECVFRAGSIZE, { flag: true }, {
    set: ({ socket, kind, int }) => {
      if (kind === 'tcp') fail('INVAL')
      socket.options.kept.set(key(IP, IPO.RECVFRAGSIZE), int() === 0 ? 0 : 1)
    }
  }),
  [key(IP, IPO.MTU), { ...inet, get: ({ socket }) => socket.pathMtu() ?? fail('NOTCONN') }],
  offOnly(IP, IPO.TRANSPARENT, 'PERM', inet),
  refused(IP, IPSEC_POLICY, 'PERM', { ...inet, get: undefined }),
  refused(IP, XFRM_POLICY, 'PERM', { ...inet, get: undefined }),
  refused(IP, IPO.NODEFRAG, 'NOPROTOOPT', inet),
  multicastTtl(IP, IPO.MULTICAST_TTL),
  loop(IP, IPO.MULTICAST_LOOP, Option.MULTICAST_LOOP_V4),
  // Only a socket of the IPv4 family starts with it on.
  [key(IP, IPO.MULTICAST_ALL), {
    ...inet,
    get: ({ socket }) => keptInt(socket, IP, IPO.MULTICAST_ALL, socket.family === 4 ? 1 : 0),
    set: strict(IP, IPO.MULTICAST_ALL)[1].set
  }],
  unicastInterface(IP, IPO.UNICAST_IF),
  // Only a raw socket takes a router alert, so Linux 6.18 reads 0 on every other one.
  [key(IP, IPO.ROUTER_ALERT), { ...inet, get: () => 0, set: () => { fail('INVAL') } }],
  bytesOption(IP, IPO.OPTIONS, () => new Uint8Array(0), ipOptions),
  multicastIf(),
  member(IP, IPO.ADD_MEMBERSHIP, (b) => mreq('join', b)), member(IP, IPO.DROP_MEMBERSHIP, (b) => mreq('leave', b)),
  member(IP, IPO.ADD_SOURCE_MEMBERSHIP, (b) => mreqSource('join', b)), member(IP, IPO.DROP_SOURCE_MEMBERSHIP, (b) => mreqSource('leave', b)),
  member(IP, IPO.BLOCK_SOURCE, (b) => mreqSource('block', b)), member(IP, IPO.UNBLOCK_SOURCE, (b) => mreqSource('unblock', b)),
  ...protocolIndependent(IP),
  // `struct ip_msfilter` is at least 16 bytes.
  [key(IP, IPO.MSFILTER), { ...inet, get: () => fail('INVAL'), set: ({ bytes }) => { fail(bytes.length < 16 ? 'INVAL' : 'ADDRNOTAVAIL') } }]
]

const v6 = (name: number, rules: Rules = {}, more: Partial<Entry> = {}): [string, Entry] => int(IPV6, name, rules, { ...inet, ...more })
const v6Flag = (name: number, start = 0): [string, Entry] => v6(name, { flag: true, start })

const IPV6_ENTRIES: ReadonlyArray<[string, Entry]> = [
  [key(IPV6, IP6.V6ONLY), {
    ...inet,
    get: ({ socket }) => socket.options.flag(Option.ONLY_V6) ? 1 : 0,
    set: ({ socket, int }) => {
      if (socket.isBound()) fail('INVAL')
      socket.setFlag(Option.ONLY_V6, int() !== 0)
    }
  }],
  hops(IPV6, IP6.UNICAST_HOPS),
  multicastTtl(IPV6, IP6.MULTICAST_HOPS),
  [key(IPV6, IP6.MULTICAST_LOOP), {
    ...loop(IPV6, IP6.MULTICAST_LOOP, Option.MULTICAST_LOOP_V6)[1],
    set: ({ socket, int }) => {
      const value = int()
      if (value !== 0 && value !== 1) fail('INVAL')
      socket.setFlag(Option.MULTICAST_LOOP_V6, value === 1)
    }
  }],
  v6(IP6.MULTICAST_IF, {}, {
    set: ({ socket, kind, int }) => {
      // A stream has no multicast.
      if (kind === 'tcp') fail('NOPROTOOPT')
      const value = int()
      if (value < 0 || value > 2) fail('NODEV')
      socket.options.kept.set(key(IPV6, IP6.MULTICAST_IF), value)
    }
  }),
  unicastInterface(IPV6, IP6.UNICAST_IF),
  v6(IP6.MTU_DISCOVER, { start: 1, least: 0, most: 5 }),
  // The two low bits are congestion notice, which TCP keeps for itself.
  v6(IP6.TCLASS, { least: -1, most: 255, reads: (value, kind) => value === -1 ? 0 : kind === 'tcp' ? value & 0xfc : value }),
  addressPreferences(),
  v6(IP6.MINHOPCOUNT, { least: 0, most: 255 }),
  v6Flag(IP6.RECVERR), v6Flag(IP6.RECVPKTINFO), v6Flag(IP6.RECVHOPLIMIT), v6Flag(IP6.RECVTCLASS), v6(IP6.DONTFRAG, { flag: true }, { lenient: true }),
  v6(IP6.AUTOFLOWLABEL, { flag: true, start: 1 }, { lenient: true }), v6Flag(IP6.ORIGDSTADDR), v6Flag(IP6.FREEBIND), v6(IP6.RECVFRAGSIZE, { flag: true }, { lenient: true }), v6Flag(IP6.RECVPATHMTU),
  v6Flag(IP6.RECVHOPOPTS), v6Flag(IP6.RECVRTHDR), v6Flag(IP6.RECVDSTOPTS), v6Flag(IP6.MULTICAST_ALL, 1), v6Flag(IP6.ROUTER_ALERT_ISOLATE),
  // RFC 2292's names for what to receive: accepted, and nothing arrives under them.
  ...IP6_2292.map((name) => v6Flag(name)),
  // RFC 2292's PKTOPTIONS: a stream reads an empty list of them.
  [key(IPV6, 6), { ...inet, get: ({ kind }) => kind === 'tcp' ? new Uint8Array(0) : failWith(E.NOPROTOOPT as number), set: () => {} }],
  // Raw sockets' alone.
  [key(IPV6, IP6.ROUTER_ALERT), { ...inet, get: () => 0, set: ({ int }) => { int(); fail('NOPROTOOPT') } }],
  // Extension headers on the way out need a right an ordinary user has not got.
  ...[IP6.HOPOPTS, IP6.DSTOPTS, IP6.RTHDRDSTOPTS].map((name) => refused(IPV6, name, 'PERM', { ...inet, get: () => new Uint8Array(0) })),
  refused(IPV6, IP6.IPSEC_POLICY, 'PERM', { ...inet, get: undefined }),
  refused(IPV6, IP6.XFRM_POLICY, 'PERM', { ...inet, get: undefined }),
  offOnly(IPV6, IP6.TRANSPARENT, 'PERM', inet),
  [key(IPV6, IP6.PATHMTU), { ...inet, get: () => fail('NOTCONN') }],
  [key(IPV6, IP6.RTHDR), { ...inet, lenient: true, get: () => new Uint8Array(0), set: ({ bytes }) => { if (bytes.length > 0) fail('INVAL') } }],
  [key(IPV6, IP6.MTU), {
    ...inet,
    get: ({ socket }) => socket.pathMtu() ?? fail('NOTCONN'),
    set: ({ int }) => { const size = int(); if (size !== 0 && size < 1280) fail('INVAL') }
  }],
  member(IPV6, IP6.JOIN_GROUP, (b) => mreq6('join', b)), member(IPV6, IP6.LEAVE_GROUP, (b) => mreq6('leave', b)),
  [key(IPV6, IP6.ADDRFORM), { ...inet, set: () => { fail('NOPROTOOPT') } }],
  ...protocolIndependent(IPV6),
  [key(ICMPV6, 1), { ...inet, set: () => {} }]
]

/** At most 255 retries, each wait twice the last and none over two minutes, the first a second. */
function deferred (seconds: number): number {
  let total = 0
  for (let step = 1, retries = 0; total < seconds && retries < 255; retries++, step = Math.min(step * 2, 120)) total += step
  return total
}

const tcp = (name: number, rules: Rules = {}, more: Partial<Entry> = {}): [string, Entry] => int(TCP, name, rules, { kinds: ['tcp'], elsewhere: 'NOPROTOOPT', ...more })
const tcpFlag = (name: number, start = 0): [string, Entry] => tcp(name, { flag: true, start })

const TCP_ENTRIES: ReadonlyArray<[string, Entry]> = [
  [key(TCP, TCPO.NODELAY), { ...tcpOnly, elsewhere: 'NOPROTOOPT', get: ({ socket }) => socket.options.flag(Option.NO_DELAY) ? 1 : 0, set: ({ socket, int }) => { socket.setFlag(Option.NO_DELAY, int() !== 0) } }],
  // 0 takes a set size away; anything else under a segment's least is refused.
  [key(TCP, TCPO.MAXSEG), {
    ...tcpOnly,
    get: ({ socket }) => keptInt(socket, TCP, TCPO.MAXSEG, 0) || ((socket as TcpSocket).madeConnection ? 1448 : 536),
    set: ({ socket, int }) => {
      const value = int()
      if (value !== 0 && (value < 88 || value > 32767)) fail('INVAL')
      socket.options.kept.set(key(TCP, TCPO.MAXSEG), value)
    }
  }],
  tcp(TCPO.CORK, { flag: true }, { set: ({ socket, int }) => { const on = int() !== 0 ? 1 : 0; socket.options.kept.set(key(TCP, TCPO.CORK), on); if (on === 0) (socket as TcpSocket).uncork() } }),
  tcpFlag(TCPO.QUICKACK, 1),
  ...[TCPO.THIN_LINEAR_TIMEOUTS, TCPO.FASTOPEN_CONNECT, TCPO.FASTOPEN_NO_COOKIE, TCPO.INQ].map((name) => strict(TCP, name, { kinds: ['tcp'], elsewhere: 'NOPROTOOPT' })),
  tcp(TCPO.SAVE_SYN, { least: 0, most: 2 }),
  [key(TCP, TCPO.THIN_DUPACK), { ...tcpOnly, get: () => 0, set: ({ int }) => { const value = int(); if (value !== 0 && value !== 1) fail('INVAL') } }],
  // The queue is no longer than the computer's `somaxconn`.
  tcp(TCPO.FASTOPEN, { least: 0, reads: (value) => Math.min(value, 4096) }),
  tcp(TCPO.TX_DELAY),
  tcp(TCPO.NOTSENT_LOWAT),
  tcp(TCPO.KEEPIDLE, { start: 7200, least: 1, most: 32767 }),
  tcp(TCPO.KEEPINTVL, { start: 75, least: 1, most: 32767 }),
  tcp(TCPO.KEEPCNT, { start: 9, least: 1, most: 127 }),
  tcp(TCPO.SYNCNT, { start: 6, least: 1, most: 127 }),
  tcp(TCPO.LINGER2, { start: 60, reads: (value) => value < 0 ? -1 : value === 0 ? 60 : value > 120 ? 120 : value }),
  // Kept as Linux keeps it, as a number of retries, and read back as the time they take: 1, 3, 7, 15 ... seconds.
  tcp(TCPO.DEFER_ACCEPT, { reads: deferred }),
  tcp(TCPO.WINDOW_CLAMP, { reads: (value) => value === 0 ? 0 : Math.max(value, 1152) }),
  tcp(TCPO.USER_TIMEOUT, { least: 0 }),
  [key(TCP, TCPO.REPAIR), { ...tcpOnly, get: () => 0, set: ({ int }) => { int(); fail('PERM') } }],
  refused(TCP, TCPO.REPAIR_QUEUE, 'PERM', { ...tcpOnly, get: () => fail('INVAL') }),
  [key(TCP, TCPO.QUEUE_SEQ), { ...tcpOnly, get: () => fail('INVAL'), set: () => { fail('INVAL') } }],
  [key(TCP, TCPO.TIMESTAMP), { ...tcpOnly, get: () => Math.floor(performance.now()) | 0, set: () => { fail('PERM') } }],
  [key(TCP, TCPO.ULP), { ...tcpOnly, get: () => new Uint8Array(0), set: ({ bytes }) => { fail(bytes.length === 0 ? 'INVAL' : 'NOENT') } }],
  [key(TCP, TCPO.FASTOPEN_KEY), { ...tcpOnly, get: () => new Uint8Array(0), set: ({ bytes }) => { if (bytes.length !== 16 && bytes.length !== 32) fail('INVAL') } }],
  [key(TCP, TCPO.ZEROCOPY_RECEIVE), { ...tcpOnly, get: () => fail('INVAL') }],
  [key(TCP, TCPO.SAVED_SYN), { ...tcpOnly, get: () => new Uint8Array(0) }],
  read(TCP, TCPO.INFO, ({ socket }) => tcpInfo(socket as TcpSocket), tcpOnly),
  read(TCP, TCPO.CC_INFO, () => new Uint8Array(0), tcpOnly),
  [key(TCP, TCPO.CONGESTION), {
    ...tcpOnly,
    get: ({ socket }) => {
      const out = new Uint8Array(16)
      const kept = socket.options.kept.get(key(TCP, TCPO.CONGESTION))
      out.set(kept instanceof Uint8Array ? kept : new TextEncoder().encode(CONGESTION[0]))
      return out
    },
    set: ({ socket, bytes }) => {
      if (bytes.length === 0) fail('INVAL')
      const end = bytes.indexOf(0)
      const name = new TextDecoder().decode(end === -1 ? bytes : bytes.subarray(0, end))
      if (!CONGESTION.includes(name)) fail('NOENT')
      socket.options.kept.set(key(TCP, TCPO.CONGESTION), new TextEncoder().encode(name))
    }
  }]
]

const udp = (name: number, rules: Rules = {}): [string, Entry] => int(UDP, name, rules, udpOnly)

const UDP_ENTRIES: ReadonlyArray<[string, Entry]> = [
  udp(UDPO.SEGMENT, { least: 0, most: 0xffff }),
  udp(UDPO.GRO, { flag: true }),
  udp(UDPO.NO_CHECK6_TX, { flag: true }),
  udp(UDPO.NO_CHECK6_RX, { flag: true }),
  [key(UDP, UDPO.CORK), {
    ...udpOnly,
    get: ({ socket }) => (socket as UdpSocket).corked ? 1 : 0,
    set: async ({ socket, call, int }) => { await (socket as UdpSocket).cork(call, int() !== 0) }
  }],
  offOnly(UDP, UDPO.ENCAP, 'NOPROTOOPT', udpOnly)
]

const TABLE: ReadonlyMap<string, Entry> = new Map([...SOCKET_ENTRIES, ...IP_ENTRIES, ...IPV6_ENTRIES, ...TCP_ENTRIES, ...UDP_ENTRIES])

/** The entry of a socket, or the errno Linux answers where its kind has no such level or name. */
function entryOf (socket: Socket, kind: Kind, level: number, name: number, reading = false): Entry {
  if (level !== SOL_SOCKET && (kind === 'unix' || kind === 'netlink')) fail('NOTSUP')
  // A level the socket does not have is one thing to read and another to set.
  if (reading && level !== SOL_SOCKET && level !== IP && level !== IPV6 && !(level === TCP && kind === 'tcp') && !(level === UDP && kind === 'udp')) fail('NOTSUP')
  if (level === IPV6 && socket.family !== 6) fail(reading ? 'NOTSUP' : 'NOPROTOOPT')
  const entry = TABLE.get(key(level, name)) ?? fail('NOPROTOOPT')
  if (entry.kinds !== undefined && !entry.kinds.includes(kind)) fail(entry.elsewhere ?? 'NOPROTOOPT')
  return entry
}

/** The IPv4 options Linux refuses a value of no bytes for; the rest read it as 0. */
const NEEDS_A_BYTE: ReadonlySet<number> = new Set([IPO.TTL, IPO.ROUTER_ALERT, IPO.FREEBIND, IPO.TRANSPARENT, IPO.MINTTL, IPO.MULTICAST_TTL, IPO.MULTICAST_LOOP, IPO.MULTICAST_ALL, IPO.UNICAST_IF])

export async function setOption (call: Call, socket: Socket, level: number, name: number, ptr: number, length: number): Promise<void> {
  const kind = kindOf(socket)
  const entry = entryOf(socket, kind, level, name)
  if (entry.set === undefined) fail('NOPROTOOPT')
  if (length < 0 || length > 4096) fail('INVAL')
  // Linux reads a null value at the IPv6 level as 0, but for the old list of options, and faults it elsewhere.
  if (ptr === 0 && length > 0 && (level !== IPV6 || name === 6)) fail('FAULT')
  const bytes = length === 0 || ptr === 0 ? new Uint8Array(length) : call.memory.bytes(ptr, length).slice()
  const int = (): number => {
    if (bytes.length >= 4) return new DataView(bytes.buffer).getInt32(0, true)
    // The IPv4 level takes a single byte, and nothing as 0.
    if (level === IP) return bytes[0] ?? (NEEDS_A_BYTE.has(name) ? fail('INVAL') : 0)
    return entry.lenient === true ? 0 : fail('INVAL')
  }
  await entry.set({ call, socket, kind, bytes, int })
}

export function getOption (call: Call, socket: Socket, level: number, name: number, ptr: number, lengthPtr: number): void {
  const kind = kindOf(socket)
  const entry = entryOf(socket, kind, level, name, true)
  if (lengthPtr === 0) fail('FAULT')
  const room = call.memory.readU32(lengthPtr)
  // A negative room is refused, but at the IPv6 level, where Linux takes it as a large one.
  if (room > 0x7fffffff && level !== IPV6) fail('INVAL')
  // A name nothing reads is refused after its length was looked at.
  const value = entry.get === undefined ? fail('NOPROTOOPT') : entry.get({ socket, kind, room })
  let bytes: Uint8Array
  if (value instanceof Uint8Array) bytes = value
  else if (level === IP && room > 0 && room < 4 && value >= 0 && value <= 255) bytes = Uint8Array.of(value)
  else bytes = new Uint8Array(Int32Array.of(value).buffer)
  const size = Math.min(room, bytes.length)
  if (ptr === 0 && size > 0) fail('FAULT')
  call.memory.bytes(ptr, size).set(bytes.subarray(0, size))
  call.memory.u32(lengthPtr, size)
}
