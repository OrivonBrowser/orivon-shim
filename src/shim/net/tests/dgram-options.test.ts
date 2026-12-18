// The options of a datagram socket, held to what Node 24 answers: the ones that only tune how a datagram travels do
// nothing and answer as Node does (the browser sends with its own settings), and the membership calls, which would
// change what the socket receives, refuse in Node's shape. Each answer here is compared with a real socket of Node's,
// bound to the loopback address, to which nothing is sent. The shim answers as Node on Linux: on another host the
// running Node's errno is read as Linux's number for its code, and a call that the host's kernel answers otherwise
// than Linux's is compared on Linux only.

import nodeDgram from 'node:dgram'
import { afterEach, describe, expect, it } from 'vitest'
import { Socket } from '../dgram-socket.js'
import { createFakeUdpSocket } from '../../tests/support/fake-udp-socket.js'
import { HOST_IS_LINUX, asLinuxErrno } from '../../tests/support/linux-errno.js'

type Call = (socket: any) => unknown
interface Outcome { answer?: unknown, threw?: Record<string, unknown> }

const opened: nodeDgram.Socket[] = []
afterEach(() => { for (const socket of opened.splice(0)) { try { socket.close() } catch { /* closed already */ } } })

/** What a call answered, or the fields of what it threw. */
function outcome (socket: unknown, call: Call): Outcome {
  try {
    return { answer: call(socket) }
  } catch (error) {
    const { name, code, errno, syscall, message, info } = error as Record<string, unknown>
    return { threw: { name, code, errno, syscall, message, info } }
  }
}

/** `outcome` of a call on the host's Node socket, its errno numbered as Node on Linux numbers it; a system error nested in `info` is numbered by its own code. */
function nodeOutcome (socket: unknown, call: Call): Outcome {
  const { answer, threw } = outcome(socket, call)
  if (threw === undefined) return { answer }
  const info = threw.info as Record<string, unknown> | undefined
  return {
    threw: {
      ...threw,
      errno: asLinuxErrno(info?.code ?? threw.code, threw.errno),
      info: info === undefined ? undefined : { ...info, errno: asLinuxErrno(info.code, info.errno) }
    }
  }
}

async function shimSocket (bound: boolean): Promise<Socket> {
  const fake = createFakeUdpSocket()
  const socket = new Socket(async () => fake.socket)
  if (bound) {
    socket.bind(0)
    await new Promise<void>((resolve) => socket.once('listening', resolve))
  }
  return socket
}

async function nodeSocket (bound: boolean): Promise<nodeDgram.Socket> {
  const socket = nodeDgram.createSocket('udp4')
  opened.push(socket)
  if (bound) await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve))
  return socket
}

/** The calls whose answer or error is Node's own, for a bound socket and for one not bound yet. */
const TUNING: ReadonlyArray<readonly [string, Call]> = [
  ['setTTL(64)', (s) => s.setTTL(64)],
  ['setTTL(1)', (s) => s.setTTL(1)],
  ['setTTL(255)', (s) => s.setTTL(255)],
  ['setTTL(0)', (s) => s.setTTL(0)],
  ['setTTL(256)', (s) => s.setTTL(256)],
  ['setTTL(NaN)', (s) => s.setTTL(NaN)],
  ['setTTL(255.5)', (s) => s.setTTL(255.5)],
  ['setTTL(0.5)', (s) => s.setTTL(0.5)],
  ['setTTL(2 ** 32)', (s) => s.setTTL(2 ** 32)],
  ['setTTL(2 ** 32 + 1)', (s) => s.setTTL(2 ** 32 + 1)],
  ['setTTL(Infinity)', (s) => s.setTTL(Infinity)],
  ['setTTL("5")', (s) => s.setTTL('5')],
  ['setTTL()', (s) => s.setTTL()],
  ['setMulticastTTL(1)', (s) => s.setMulticastTTL(1)],
  ['setMulticastTTL(0)', (s) => s.setMulticastTTL(0)],
  ['setMulticastTTL(255)', (s) => s.setMulticastTTL(255)],
  ['setMulticastTTL(256)', (s) => s.setMulticastTTL(256)],
  ['setMulticastTTL(-1)', (s) => s.setMulticastTTL(-1)],
  ['setMulticastTTL(NaN)', (s) => s.setMulticastTTL(NaN)],
  ['setMulticastTTL(0.5)', (s) => s.setMulticastTTL(0.5)],
  ['setMulticastTTL(1e10)', (s) => s.setMulticastTTL(1e10)],
  ['setMulticastTTL("x")', (s) => s.setMulticastTTL('x')],
  ['setMulticastLoopback(true)', (s) => s.setMulticastLoopback(true)],
  ['setMulticastLoopback(false)', (s) => s.setMulticastLoopback(false)],
  ['setMulticastLoopback(0)', (s) => s.setMulticastLoopback(0)],
  ['setMulticastLoopback()', (s) => s.setMulticastLoopback()],
  ['setBroadcast(true)', (s) => s.setBroadcast(true)],
  ['setBroadcast(false)', (s) => s.setBroadcast(false)],
  ['setBroadcast()', (s) => s.setBroadcast()],
  ['setMulticastInterface("127.0.0.1")', (s) => s.setMulticastInterface('127.0.0.1')],
  ['setMulticastInterface("")', (s) => s.setMulticastInterface('')],
  ['setMulticastInterface("localhost")', (s) => s.setMulticastInterface('localhost')],
  ['setMulticastInterface(5)', (s) => s.setMulticastInterface(5)],
  ['setMulticastInterface()', (s) => s.setMulticastInterface()],
  ['setRecvBufferSize(65536)', (s) => s.setRecvBufferSize(65536)],
  ['setRecvBufferSize(0)', (s) => s.setRecvBufferSize(0)],
  ['setRecvBufferSize(-1)', (s) => s.setRecvBufferSize(-1)],
  ['setRecvBufferSize(1.5)', (s) => s.setRecvBufferSize(1.5)],
  ['setRecvBufferSize("x")', (s) => s.setRecvBufferSize('x')],
  ['setRecvBufferSize()', (s) => s.setRecvBufferSize()],
  ['setSendBufferSize(65536)', (s) => s.setSendBufferSize(65536)],
  ['setSendBufferSize(-1)', (s) => s.setSendBufferSize(-1)],
  ['setSendBufferSize()', (s) => s.setSendBufferSize()]
]

/** Memberships Node itself answers with an error whatever the system holds: a call with no group, or one that names none, or a drop of a group never joined. */
const MEMBERSHIP_ERRORS: ReadonlyArray<readonly [string, Call]> = [
  ['addMembership()', (s) => s.addMembership()],
  ['addMembership("")', (s) => s.addMembership('')],
  ['addMembership("x")', (s) => s.addMembership('x')],
  ['addMembership(5)', (s) => s.addMembership(5)],
  ['addMembership("1.2.3.4")', (s) => s.addMembership('1.2.3.4')],
  ['dropMembership()', (s) => s.dropMembership()],
  ['dropMembership("x")', (s) => s.dropMembership('x')],
  ['dropMembership(5)', (s) => s.dropMembership(5)],
  ['dropMembership("1.2.3.4")', (s) => s.dropMembership('1.2.3.4')],
  ['dropMembership("224.0.0.251")', (s) => s.dropMembership('224.0.0.251')],
  ['dropMembership("224.0.0.251", "127.0.0.1")', (s) => s.dropMembership('224.0.0.251', '127.0.0.1')],
  ['addSourceSpecificMembership()', (s) => s.addSourceSpecificMembership()],
  ['addSourceSpecificMembership(1, 2)', (s) => s.addSourceSpecificMembership(1, 2)],
  ['addSourceSpecificMembership("10.0.0.1")', (s) => s.addSourceSpecificMembership('10.0.0.1')],
  ['addSourceSpecificMembership("x", "232.1.1.1")', (s) => s.addSourceSpecificMembership('x', '232.1.1.1')],
  ['addSourceSpecificMembership("10.0.0.1", "1.2.3.4", "127.0.0.1")', (s) => s.addSourceSpecificMembership('10.0.0.1', '1.2.3.4', '127.0.0.1')],
  ['dropSourceSpecificMembership()', (s) => s.dropSourceSpecificMembership()],
  ['dropSourceSpecificMembership("10.0.0.1")', (s) => s.dropSourceSpecificMembership('10.0.0.1')],
  ['dropSourceSpecificMembership("10.0.0.1", "232.1.1.1", "127.0.0.1")', (s) => s.dropSourceSpecificMembership('10.0.0.1', '232.1.1.1', '127.0.0.1')]
]

/**
 * Calls the host's libuv and kernel answer, not Node's own argument checks, and another system answers otherwise than
 * Linux: -1 is a multicast TTL on Windows, a socket not bound yet is ENOTSOCK there, and a group no interface holds is
 * EINVAL on one system and EADDRNOTAVAIL on another. The shim answers as Node on Linux, so these are compared with the
 * running Node on Linux only.
 */
const KERNEL_BOUND: ReadonlySet<string> = new Set(['setMulticastTTL(-1)'])
const KERNEL_UNBOUND: ReadonlySet<string> = new Set(['setMulticastTTL(-1)', 'setRecvBufferSize(65536)', 'setRecvBufferSize(0)', 'setSendBufferSize(65536)'])
const KERNEL_MEMBERSHIP: ReadonlySet<string> = new Set([
  'addMembership("1.2.3.4")', 'dropMembership("1.2.3.4")',
  'addSourceSpecificMembership("10.0.0.1", "1.2.3.4", "127.0.0.1")', 'dropSourceSpecificMembership("10.0.0.1", "232.1.1.1", "127.0.0.1")'
])
const linuxOnly = (kernel: ReadonlySet<string>, label: string): boolean => !HOST_IS_LINUX && kernel.has(label)

describe('the options of a bound dgram socket that tune delivery answer as Node 24 does', () => {
  for (const [label, call] of TUNING) {
    it.skipIf(linuxOnly(KERNEL_BOUND, label))(label, async () => {
      expect(outcome(await shimSocket(true), call)).toEqual(nodeOutcome(await nodeSocket(true), call))
    })
  }

  it('an answer is the value the call was given, where Node answers it, and nothing otherwise', async () => {
    const socket = await shimSocket(true)
    expect([socket.setTTL(64), socket.setMulticastTTL(1), socket.setMulticastLoopback(true), socket.setBroadcast(true)]).toEqual([64, 1, true, undefined])
    expect([socket.setMulticastInterface('127.0.0.1'), socket.setRecvBufferSize(4096), socket.setSendBufferSize(4096)]).toEqual([undefined, undefined, undefined])
  })
})

describe('the same options before the socket is bound: the errors of a socket that does not exist yet', () => {
  for (const [label, call] of TUNING) {
    it.skipIf(linuxOnly(KERNEL_UNBOUND, label))(label, async () => {
      expect(outcome(await shimSocket(false), call)).toEqual(nodeOutcome(await nodeSocket(false), call))
    })
  }

  it('a bind still on its way counts as not bound', async () => {
    const socket = await shimSocket(false)
    socket.bind(0)
    expect(outcome(socket, (s) => s.setTTL(5)).threw).toMatchObject({ code: 'EBADF', errno: -9, syscall: 'setTTL', message: 'setTTL EBADF' })
    await new Promise<void>((resolve) => socket.once('listening', resolve))
    expect(socket.setTTL(5)).toBe(5)
  })
})

describe('the membership calls', () => {
  for (const [label, call] of MEMBERSHIP_ERRORS) {
    it.skipIf(linuxOnly(KERNEL_MEMBERSHIP, label))(`${label} throws what Node throws`, async () => {
      expect(outcome(await shimSocket(true), call)).toEqual(nodeOutcome(await nodeSocket(true), call))
    })
  }

  it.each([
    ['addMembership', ['224.0.0.251']],
    ['addMembership', ['239.255.255.250', '127.0.0.1']],
    ['addMembership', ['ff02::fb']],
    ['addSourceSpecificMembership', ['10.0.0.1', '232.1.1.1']],
    ['addSourceSpecificMembership', ['10.0.0.1', '232.1.1.1', '127.0.0.1']]
  ] as const)('%s(%j) is refused as a call the caller has no right to make: EACCES, in Node\'s shape, with the reason', async (member, args) => {
    const socket = await shimSocket(true)
    const { threw } = outcome(socket, (s) => s[member](...args))
    expect(threw).toMatchObject({ name: 'Error', code: 'EACCES', errno: -13, syscall: member })
    expect(threw?.message).toMatch(new RegExp(`^${member} EACCES - Orivon does not join multicast groups`))
    expect(Object.keys(threw as object)).not.toContain('address')
    let error: Record<string, unknown> | undefined
    try { (socket as any)[member](...args) } catch (caught) { error = caught as Record<string, unknown> }
    expect(error?.orivonCode).toBe('denied')
  })

  it('refuses the same before the socket is bound, which Node answers as it does after', async () => {
    const socket = await shimSocket(false)
    expect(outcome(socket, (s) => s.addMembership('224.0.0.251')).threw).toMatchObject({ code: 'EACCES', syscall: 'addMembership' })
  })

  it('takes a membership from no socket, so a library that wraps it in a try reaches its own fallback after tuning the socket', async () => {
    const socket = await shimSocket(true)
    const steps: string[] = []
    try {
      socket.setMulticastTTL(255)
      socket.setMulticastLoopback(true)
      socket.setBroadcast(true)
      steps.push('tuned')
      socket.addMembership('224.0.0.251')
      steps.push('joined')
    } catch {
      steps.push('fallback')
    }
    expect(steps).toEqual(['tuned', 'fallback'])
  })
})

describe('the options of a closed socket', () => {
  it.each([...TUNING.slice(0, 1), ['addMembership("224.0.0.251")', (s: any) => s.addMembership('224.0.0.251')], ['setRecvBufferSize(4096)', (s: any) => s.setRecvBufferSize(4096)]] as const)(
    '%s throws Node\'s "Not running"', async (_label, call) => {
      const socket = await shimSocket(true)
      socket.close()
      expect(outcome(socket, call).threw).toMatchObject({ name: 'Error', code: 'ERR_SOCKET_DGRAM_NOT_RUNNING', message: 'Not running' })
    })
})
