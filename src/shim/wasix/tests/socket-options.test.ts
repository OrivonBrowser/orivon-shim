// What setsockopt and getsockopt answer, one row an option, each as Linux answers an ordinary user (checked against Linux
// by the C library's own tests). A set value of 1 and then 0 where a row does not say otherwise.

import { describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { PathError } from '../../wasi/fds.js'
import { E } from '../errno.js'
import type { FamilyNet } from '../kernel/sockets/family.js'
import { getOption, IP, IPV6, SO, TCP, UDP, setOption } from '../kernel/sockets/sockopt.js'
import { SOL_SOCKET } from '../kernel/sockets/linux-numbers.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import type { Socket } from '../kernel/sockets/socket.js'
import type { Call } from '../kernel/types.js'

type Kind = 'tcp' | 'udp' | 'tcp6' | 'udp6'

const net = {} as FamilyNet
const socketOf = (kind: Kind): Socket => {
  const family = kind.endsWith('6') ? 6 : 4
  return kind.startsWith('tcp') ? new TcpSocket(net, family) : new UdpSocket(net, family)
}

const POINTER = 64
const LENGTH = 32

function callOver (): Call {
  const memory = new GuestMemory()
  memory.bind(new WebAssembly.Memory({ initial: 1 }))
  return { memory } as unknown as Call
}

const named = (error: unknown): string => {
  if (!(error instanceof PathError)) throw error
  return Object.entries(E).find(([, value]) => value === error.errno)?.[0] ?? String(error.errno)
}

async function set (socket: Socket, level: number, name: number, value: number | Uint8Array): Promise<string> {
  const call = callOver()
  const bytes = typeof value === 'number' ? new Uint8Array(Int32Array.of(value).buffer) : value
  call.memory.bytes(POINTER, bytes.length).set(bytes)
  try {
    await setOption(call, socket, level, name, POINTER, bytes.length)
    return 'ok'
  } catch (error) { return named(error) }
}

/** The first four bytes read, as an int, with how many came back; or the errno. */
function get (socket: Socket, level: number, name: number): string {
  const call = callOver()
  call.memory.u32(LENGTH, 256)
  try {
    getOption(call, socket, level, name, POINTER, LENGTH)
  } catch (error) { return named(error) }
  const length = call.memory.readU32(LENGTH)
  const first = new Uint8Array(4)
  first.set(call.memory.bytes(POINTER, Math.min(length, 4)))
  return `${new Int32Array(first.buffer)[0]}/${length}`
}

/** level, option, kinds, what reads first, set 1, reads, set 0, reads. */
type Row = readonly [string, number, number, readonly Kind[], string, string, string, string, string]
const both: readonly Kind[] = ['tcp', 'udp']
const v6: readonly Kind[] = ['tcp6', 'udp6']
const flag = (text: string, level: number, name: number, kinds = both): Row => [text, level, name, kinds, '0/4', 'ok', '1/4', 'ok', '0/4']

const rows: readonly Row[] = [
  ['SO_DEBUG', SOL_SOCKET, SO.DEBUG, both, '0/4', 'ACCES', '0/4', 'ok', '0/4'],
  ['SO_MARK', SOL_SOCKET, SO.MARK, both, '0/4', 'PERM', '0/4', 'PERM', '0/4'],
  ['SO_SNDBUFFORCE', SOL_SOCKET, SO.SNDBUFFORCE, both, 'NOPROTOOPT', 'PERM', 'NOPROTOOPT', 'PERM', 'NOPROTOOPT'],
  ['SO_RCVBUFFORCE', SOL_SOCKET, SO.RCVBUFFORCE, both, 'NOPROTOOPT', 'PERM', 'NOPROTOOPT', 'PERM', 'NOPROTOOPT'],
  ['SO_INCOMING_CPU', SOL_SOCKET, SO.INCOMING_CPU, both, '-1/4', 'ok', '1/4', 'ok', '0/4'],
  ['SO_TIMESTAMPING', SOL_SOCKET, SO.TIMESTAMPING, both, '0/8', 'ok', '1/8', 'ok', '0/8'],
  ['IP_TRANSPARENT', IP, 19, both, '0/4', 'PERM', '0/4', 'ok', '0/4'],
  ['IP_IPSEC_POLICY', IP, 16, both, 'NOPROTOOPT', 'PERM', 'NOPROTOOPT', 'PERM', 'NOPROTOOPT'],
  ['IP_XFRM_POLICY', IP, 17, both, 'NOPROTOOPT', 'PERM', 'NOPROTOOPT', 'PERM', 'NOPROTOOPT'],
  ['TCP_REPAIR', TCP, 19, ['tcp'], '0/4', 'PERM', '0/4', 'PERM', '0/4'],
  ['TCP_REPAIR_QUEUE', TCP, 20, ['tcp'], 'INVAL', 'PERM', 'INVAL', 'PERM', 'INVAL'],
  ['TCP_QUEUE_SEQ', TCP, 21, ['tcp'], 'INVAL', 'INVAL', 'INVAL', 'INVAL', 'INVAL'],
  ['UDP_ENCAP', UDP, 100, ['udp'], '0/4', 'NOPROTOOPT', '0/4', 'ok', '0/4'],
  flag('IPV6_2292PKTINFO', IPV6, 2, v6),
  flag('IPV6_2292HOPOPTS', IPV6, 3, v6),
  flag('IPV6_2292HOPLIMIT', IPV6, 8, v6),
  flag('IPV6_ROUTER_ALERT_ISOLATE', IPV6, 30, v6),
  ['IPV6_MULTICAST_ALL', IPV6, 29, v6, '1/4', 'ok', '1/4', 'ok', '0/4'],
  ['IPV6_MULTICAST_HOPS', IPV6, 18, ['tcp6'], '1/4', 'NOPROTOOPT', '1/4', 'NOPROTOOPT', '1/4'],
  ['IPV6_MULTICAST_IF', IPV6, 17, ['tcp6'], '0/4', 'NOPROTOOPT', '0/4', 'NOPROTOOPT', '0/4'],
  ['IPV6_TCLASS on a stream', IPV6, 67, ['tcp6'], '0/4', 'ok', '0/4', 'ok', '0/4'],
  ['IPV6_TCLASS on a datagram socket', IPV6, 67, ['udp6'], '0/4', 'ok', '1/4', 'ok', '0/4'],
  ['IPV6_ADDR_PREFERENCES', IPV6, 72, v6, '1280/4', 'ok', '1025/4', 'ok', '1280/4'],
  ['IPV6_UNICAST_IF', IPV6, 76, v6, '0/4', 'ADDRNOTAVAIL', '0/4', 'ok', '0/4'],
  ['IP_ROUTER_ALERT', IP, 5, both, '0/4', 'INVAL', '0/4', 'INVAL', '0/4'],
  ['IPV6_ROUTER_ALERT', IPV6, 22, v6, '0/4', 'NOPROTOOPT', '0/4', 'NOPROTOOPT', '0/4'],
  ['IPV6_HOPOPTS', IPV6, 54, v6, '0/0', 'PERM', '0/0', 'PERM', '0/0'],
  ['IPV6_HDRINCL', IPV6, 36, v6, 'NOPROTOOPT', 'NOPROTOOPT', 'NOPROTOOPT', 'NOPROTOOPT', 'NOPROTOOPT'],
  ['IPV6_RTHDR', IPV6, 57, v6, '0/0', 'INVAL', '0/0', 'INVAL', '0/0'],
  ['IPV6_MTU unconnected', IPV6, 24, v6, 'NOTCONN', 'INVAL', 'NOTCONN', 'ok', 'NOTCONN'],
  ['IPV6_TRANSPARENT', IPV6, 75, v6, '0/4', 'PERM', '0/4', 'ok', '0/4']
]

describe('socket options', () => {
  it.each(rows.flatMap((row) => row[3].map((kind) => [row[0], kind, row] as const)))('%s on %s', async (_text, kind, row) => {
    const [, level, name, , first, one, afterOne, zero, afterZero] = row
    const socket = socketOf(kind)
    expect([get(socket, level, name), await set(socket, level, name, 1), get(socket, level, name), await set(socket, level, name, 0), get(socket, level, name)])
      .toEqual([first, one, afterOne, zero, afterZero])
  })

  it('takes a transmission time by the monotonic clock, and no other', async () => {
    const socket = socketOf('udp')
    const clock = (id: number): Uint8Array => new Uint8Array(Int32Array.of(id, 0).buffer)
    expect(await set(socket, SOL_SOCKET, SO.TXTIME, clock(1))).toBe('ok')
    expect(get(socket, SOL_SOCKET, SO.TXTIME)).toBe('1/8')
    expect(await set(socket, SOL_SOCKET, SO.TXTIME, clock(0))).toBe('PERM')
    expect(await set(socket, SOL_SOCKET, SO.TXTIME, 1)).toBe('INVAL')
  })
})
