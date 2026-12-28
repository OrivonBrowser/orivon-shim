// A connect that names its own `lookup`, or an address `family`: what the lookup is called with, what a connect does
// with each answer, which address it dials and in which order, and the events and errors on the way. Each case that
// Node can answer on this machine's loopback runs Node's own `net.connect` beside the shim's socket, so what is
// asserted is Node's behaviour, measured on Node 24.11.1; the cases that need a second address family or an address
// that does not answer run the shim only, against a stand-in for the browser's dial (`kDial`).

import { Socket as RealSocketClass, connect as realConnect, createServer as createRealServer, setDefaultAutoSelectFamily as realSetAutoSelectFamily, type Server as RealServer, type Socket as RealSocket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { TcpSocket } from '../../../contracts/handles.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { asLinuxErrno } from '../../tests/support/linux-errno.js'
import { Socket, kDial, type NetDialFn } from '../socket.js'
import { lookup as shimDnsLookup } from '../dns.js'
import { connectTls } from '../tls.js'
import { setDefaultAutoSelectFamily, setDefaultAutoSelectFamilyAttemptTimeout } from '../auto-select-family.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type LookupCallback = (...answer: unknown[]) => void
type Lookup = (host: string, options: Record<string, unknown>, callback: LookupCallback) => void
type Verdict = 'ok' | 'refuse' | 'hang' | 'deny' | 'noroute'
type Entry = unknown[]

const EVENTS = ['lookup', 'connectionAttempt', 'connectionAttemptFailed', 'connectionAttemptTimeout', 'connect', 'error'] as const

afterEach(() => {
  setDefaultAutoSelectFamily(true)
  realSetAutoSelectFamily(true)
  setDefaultAutoSelectFamilyAttemptTimeout(250)
  delete (globalThis as GlobalWithOrivon).orivon
  vi.useRealTimers()
})

/** An error as an assertion compares it: the fields Node sets, and the errors an AggregateError holds. An error of the host's own Node (`fromHost`) has its errno as Node on Linux numbers it, the numbering the shim answers in. */
function plain (value: unknown, fromHost = false): unknown {
  if (!(value instanceof Error)) return value
  const error = value as Error & { code?: string, errno?: number, syscall?: string, address?: string, port?: number, host?: string, errors?: Error[] }
  const fields: Record<string, unknown> = { name: error.constructor.name, message: error.message }
  for (const key of ['code', 'errno', 'syscall', 'address', 'port', 'host'] as const) if (error[key] !== undefined) fields[key] = error[key]
  if (fromHost && fields.errno !== undefined) fields.errno = asLinuxErrno(fields.code, fields.errno)
  if (error.errors !== undefined) fields.errors = error.errors.map((inner) => plain(inner, fromHost))
  return fields
}

/** The events of a socket until it closes, each as `[name, ...arguments]`. */
async function record (socket: RealSocket | Socket, events: readonly string[] = EVENTS): Promise<Entry[]> {
  const log: Entry[] = []
  const fromHost = socket instanceof RealSocketClass
  for (const event of events) socket.on(event, (...args: unknown[]) => { log.push([event, ...args.map((arg) => plain(arg, fromHost))]) })
  socket.on('data', () => {})
  await new Promise<void>((resolve) => {
    socket.once('connect', () => setTimeout(resolve, 5))
    socket.once('close', () => resolve())
  })
  return log
}

/** A stand-in for the browser's dial: what each address answers, and what was asked of it. */
function broker (decide: (host: string) => Verdict = () => 'ok'): { dial: NetDialFn, dials: Array<{ host: string, port: number, signal?: AbortSignal, at: number }> } {
  const dials: Array<{ host: string, port: number, signal?: AbortSignal, at: number }> = []
  const failure = (code: string, platformCode?: string): Error => Object.assign(new Error(code), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })
  const dial: NetDialFn = async (options) => {
    dials.push({ ...options, at: Date.now() })
    switch (decide(options.host)) {
      case 'ok': return createFakeTcpSocket({ remoteAddress: options.host, remotePort: options.port }).socket
      case 'refuse': throw failure('unreachable', 'ECONNREFUSED')
      case 'noroute': throw failure('unreachable', 'ENETUNREACH')
      case 'deny': throw failure('denied')
      case 'hang': return await new Promise<TcpSocket>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => { reject(failure('closed')) }, { once: true })
      })
    }
  }
  return { dial, dials }
}

function shimSocket (dial: NetDialFn): Socket {
  return new Socket({ [kDial]: dial })
}

/** A lookup that records what it is called with, then answers with `answer` in a later turn, as a resolver does: Node's own events of a lookup that answers at once are over before a listener could hear them. */
function lookupAnswering (answer: (options: Record<string, unknown>) => unknown[]): { lookup: Lookup, calls: Array<{ host: string, options: Record<string, unknown> }> } {
  const calls: Array<{ host: string, options: Record<string, unknown> }> = []
  return { calls, lookup: (host, options, callback) => { calls.push({ host, options: { ...options } }); setImmediate(() => { callback(...answer(options)) }) } }
}

/** A lookup that answers `answer` before it returns: for the tests that run on a clock of their own. */
const now = (...answer: unknown[]): Lookup => (_host, _options, callback) => { callback(...answer) }

/** A lookup that answers `answer` in a later turn. */
const later = (...answer: unknown[]): Lookup => (_host, _options, callback) => { setImmediate(() => { callback(...answer) }) }

const listAnswer = (...addresses: Array<[string, number]>): unknown[] => [null, addresses.map(([address, family]) => ({ address, family }))]

let servers: RealServer[] = []
/** A loopback server for Node's own connect to reach, and a port nothing listens on. */
async function loopback (): Promise<{ port: number, deadPort: number }> {
  const make = async (): Promise<RealServer> => {
    const server = createRealServer((socket) => { socket.on('error', () => {}); socket.end() })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return server
  }
  const live = await make()
  const closing = await make()
  const deadPort = (closing.address() as { port: number }).port
  await new Promise<void>((resolve) => closing.close(() => resolve()))
  return { port: (live.address() as { port: number }).port, deadPort }
}
afterEach(async () => {
  for (const server of servers) await new Promise<void>((resolve) => { server.close(() => resolve()) })
  servers = []
})

/** The same connect run by Node and by the shim, with the same options, and what each recorded. */
async function bothConnect (options: (ports: { port: number }) => Record<string, unknown>, decide?: (host: string) => Verdict, port?: number): Promise<{ node: Entry[], shim: Entry[], dials: ReturnType<typeof broker>['dials'] }> {
  const ports = await loopback()
  const usePort = port ?? ports.port
  const node = await record(realConnect(options({ port: usePort }) as { port: number }))
  const { dial, dials } = broker(decide)
  const socket = shimSocket(dial)
  const shim = record(socket)
  socket.connect(options({ port: usePort }))
  return { node, shim: await shim, dials }
}

describe('what a connect asks its lookup', () => {
  /** The options the lookup of one connect was called with, run by Node and by the shim. */
  async function asked (extra: Record<string, unknown>, answer: unknown[]): Promise<{ node: Record<string, unknown> | undefined, shim: Record<string, unknown> | undefined }> {
    const nodeSide = lookupAnswering(() => answer)
    const shimSide = lookupAnswering(() => answer)
    const ports = await loopback()
    await record(realConnect({ host: 'name.test', port: ports.port, ...extra, lookup: nodeSide.lookup } as { port: number }))
    const socket = shimSocket(broker().dial)
    const logged = record(socket)
    socket.connect({ host: 'name.test', port: ports.port, ...extra, lookup: shimSide.lookup })
    await logged
    expect(shimSide.calls).toHaveLength(1)
    expect(nodeSide.calls).toHaveLength(1)
    expect(shimSide.calls[0]?.host).toBe('name.test')
    return { node: nodeSide.calls[0]?.options, shim: shimSide.calls[0]?.options }
  }
  const list = listAnswer(['127.0.0.1', 4])
  const one = [null, '127.0.0.1', 4]

  it('asks for every address with the family unset, as Node does, and for the addresses ADDRCONFIG allows', async () => {
    const { node, shim } = await asked({}, list)
    expect(node).toMatchObject({ all: true })
    expect(shim).toEqual({ family: undefined, hints: 32, all: true })
  })

  it('asks for one address when autoSelectFamily is off, in the option or in the default', async () => {
    const option = await asked({ autoSelectFamily: false }, one)
    expect(option.shim).toEqual({ family: undefined, hints: 32 })
    expect(option.node).not.toHaveProperty('all')
    setDefaultAutoSelectFamily(false)
    realSetAutoSelectFamily(false)
    const byDefault = await asked({}, one)
    expect(byDefault.shim).toEqual({ family: undefined, hints: 32 })
    expect(byDefault.node).not.toHaveProperty('all')
    setDefaultAutoSelectFamily(true)
    realSetAutoSelectFamily(true)
    const overridden = await asked({ autoSelectFamily: true }, list)
    expect(overridden.shim).toHaveProperty('all', true)
  })

  it('passes a family of 4 or 6, and the names IPv4 and IPv6, as numbers, with no hints and no list', async () => {
    for (const [family, number, answer] of [[4, 4, [null, '127.0.0.1', 4]], [6, 6, [null, '::1', 6]], ['IPv4', 4, [null, '127.0.0.1', 4]], ['IPv6', 6, [null, '::1', 6]]] as const) {
      const { shim } = await asked({ family }, [...answer])
      expect(shim).toEqual({ family: number, hints: 0 })
    }
    const { node } = await asked({ family: 4 }, one)
    expect(node).toMatchObject({ family: 4, hints: 0 })
    expect(node).not.toHaveProperty('all')
  })

  it('keeps the hints the app gave, passes a family it cannot judge on, and asks for one address when localAddress is set', async () => {
    const hinted = await asked({ hints: 5 }, list)
    expect(hinted.shim).toEqual({ family: undefined, hints: 5, all: true })
    expect(hinted.node).toMatchObject({ hints: 5, all: true })
    const odd = await asked({ family: 5 }, list)
    expect(odd.shim).toEqual({ family: 5, hints: 32, all: true })
    expect(odd.node).toMatchObject({ family: 5, all: true })
    const bound = await asked({ localAddress: '127.0.0.1' }, one)
    expect(bound.shim).toEqual({ family: undefined, hints: 32 })
    expect(bound.node).not.toHaveProperty('all')
  })

  it('never calls the lookup for a host that is an IP address, and dials it as it stands', async () => {
    const { lookup, calls } = lookupAnswering(() => [null, '1.2.3.4', 4])
    const { dial, dials } = broker()
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: '127.0.0.1', port: 80, family: 6, lookup })
    await logged
    expect(calls).toEqual([])
    expect(dials.map(({ host }) => host)).toEqual(['127.0.0.1'])
  })
})

describe('what a connect does with the lookup\'s answer', () => {
  it('dials the address a list names, emits lookup for it, and connects', async () => {
    const { lookup } = lookupAnswering(() => listAnswer(['127.0.0.1', 4]))
    const { node, shim, dials } = await bothConnect(({ port }) => ({ host: 'name.test', lookup, port }))
    expect(shim.map(([event]) => event)).toEqual(node.map(([event]) => event))
    expect(shim[0]).toEqual(['lookup', null, '127.0.0.1', 4, 'name.test'])
    expect(node[0]).toEqual(['lookup', null, '127.0.0.1', 4, 'name.test'])
    expect(dials).toHaveLength(1)
    expect(dials[0]).toMatchObject({ host: '127.0.0.1' })
    expect(dials[0]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('treats one answer where a list was asked for as an invalid address, as Node does', async () => {
    const { lookup } = lookupAnswering(() => [null, '127.0.0.1', 4])
    const { node, shim, dials } = await bothConnect(({ port }) => ({ host: 'name.test', port, lookup }))
    expect(shim).toEqual(node)
    expect(shim.at(-1)).toEqual(['error', { name: 'TypeError', message: 'Invalid IP address: undefined', code: 'ERR_INVALID_IP_ADDRESS' }])
    expect(dials).toEqual([])
  })

  it('answers a lookup that failed with the lookup\'s own error, after the lookup event, and dials nothing', async () => {
    const failing = Object.assign(new Error('no such name'), { code: 'EBOOM' })
    for (const options of [{}, { autoSelectFamily: false }]) {
      const { node, shim, dials } = await bothConnect(({ port }) => ({ host: 'name.test', port, ...options, lookup: later(failing) }))
      expect(shim).toEqual(node)
      expect(shim.map(([event]) => event)).toEqual(['lookup', 'error'])
      expect(shim[0]).toEqual(['lookup', plain(failing), undefined, undefined, 'name.test'])
      expect(dials).toEqual([])
    }
  })

  it('refuses an address that is not an address, and a family that is not 4 or 6, with the errors Node throws', async () => {
    const cases: Array<[Record<string, unknown>, unknown[]]> = [
      [{ autoSelectFamily: false }, [null, 'not-an-ip', 4]],
      [{ autoSelectFamily: false }, [null, '127.0.0.1', 5]],
      [{}, listAnswer(['zzz', 4])],
      [{}, listAnswer(['127.0.0.1', 5])]
    ]
    for (const [extra, answer] of cases) {
      const { node, shim, dials } = await bothConnect(({ port }) => ({ host: 'name.test', port, ...extra, lookup: later(...answer) }))
      expect(shim).toEqual(node)
      expect(dials).toEqual([])
    }
    const family = await bothConnect(({ port }) => ({ host: 'name.test', port, autoSelectFamily: false, lookup: later(null, '127.0.0.1', 5) }))
    expect(family.shim.at(-1)).toMatchObject(['error', { name: 'RangeError', code: 'ERR_INVALID_ADDRESS_FAMILY', host: 'name.test', port: expect.any(Number) }])
  })

  it('dials one address of a list that holds one, as a plain dial: its failure is an error, never an AggregateError', async () => {
    const { lookup } = lookupAnswering(() => listAnswer(['127.0.0.1', 4]))
    const { deadPort } = await loopback()
    const { node } = await bothConnect(({ port }) => ({ host: 'name.test', port, lookup }), undefined, deadPort)
    const { dial } = broker(() => 'refuse')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'name.test', port: deadPort, lookup })
    const shim = await logged
    expect(shim).toEqual(node)
    expect(shim.map(([event]) => event)).toEqual(['lookup', 'connectionAttempt', 'connectionAttemptFailed', 'error'])
    expect(socket.autoSelectFamilyAttemptedAddresses).toBeUndefined()
  })

  it('lists every address once, however often the lookup repeats it', async () => {
    const { dial, dials } = broker(() => 'refuse')
    const socket = shimSocket(dial)
    socket.on('error', () => {})
    const logged = record(socket)
    socket.connect({ host: 'name.test', port: 80, lookup: later(...listAnswer(['10.0.0.1', 4], ['10.0.0.1', 4])) })
    await logged
    expect(dials.map(({ host }) => host)).toEqual(['10.0.0.1'])
  })
})

describe('several addresses', () => {
  it('tries the family of the first address first, then alternates, each address once', async () => {
    const { dial, dials } = broker(() => 'refuse')
    const socket = shimSocket(dial)
    const log = record(socket)
    socket.connect({ host: 'name.test', port: 80, lookup: lookupAnswering(() => listAnswer(['10.0.0.1', 4], ['10.0.0.2', 4], ['2001:db8::1', 6], ['2001:db8::2', 6], ['10.0.0.3', 4])).lookup })
    await log
    expect(dials.map(({ host }) => host)).toEqual(['10.0.0.1', '2001:db8::1', '10.0.0.2', '2001:db8::2', '10.0.0.3'])
    const v6First = broker(() => 'refuse')
    const second = shimSocket(v6First.dial)
    const secondLog = record(second)
    second.connect({ host: 'name.test', port: 80, lookup: lookupAnswering(() => listAnswer(['2001:db8::1', 6], ['10.0.0.1', 4])).lookup })
    await secondLog
    expect(v6First.dials.map(({ host }) => host)).toEqual(['2001:db8::1', '10.0.0.1'])
  })

  it('goes on to the next address when one refuses, and connects to the first that answers', async () => {
    const { dial, dials } = broker((host) => host === '10.0.0.2' ? 'ok' : 'refuse')
    const socket = shimSocket(dial)
    const log = await (async () => { const logged = record(socket); socket.connect({ host: 'name.test', port: 80, lookup: lookupAnswering(() => listAnswer(['10.0.0.1', 4], ['10.0.0.2', 4], ['10.0.0.3', 4])).lookup }); return await logged })()
    expect(dials.map(({ host }) => host)).toEqual(['10.0.0.1', '10.0.0.2'])
    expect(log.map(([event]) => event)).toEqual(['lookup', 'lookup', 'lookup', 'connectionAttempt', 'connectionAttemptFailed', 'connectionAttempt', 'connect'])
    expect(log[4]).toEqual(['connectionAttemptFailed', '10.0.0.1', 80, 4, { name: 'Error', message: 'connect ECONNREFUSED 10.0.0.1:80', code: 'ECONNREFUSED', errno: -111, syscall: 'connect', address: '10.0.0.1', port: 80 }])
    expect(socket.autoSelectFamilyAttemptedAddresses).toEqual(['10.0.0.1:80', '10.0.0.2:80'])
    expect(socket.remoteAddress).toBe('10.0.0.2')
  })

  it('ends with an AggregateError of every refusal, whose code is the first one\'s, when none answers', async () => {
    const { dial } = broker(() => 'refuse')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'name.test', port: 80, lookup: lookupAnswering(() => listAnswer(['10.0.0.1', 4], ['2001:db8::1', 6])).lookup })
    const log = await logged
    const error = log.at(-1)?.[1] as { name: string, message: string, code: string, errors: Array<{ message: string }> }
    expect(error).toMatchObject({ name: 'AggregateError', message: '', code: 'ECONNREFUSED' })
    expect(error.errors.map(({ message }) => message)).toEqual(['connect ECONNREFUSED 10.0.0.1:80', 'connect ECONNREFUSED 2001:db8::1:80'])
  })

  it('answers an address with no route as Node does for no route, with errno -101', async () => {
    const { dial } = broker(() => 'noroute')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'name.test', port: 80, family: 6, lookup: lookupAnswering(() => [null, '2001:db8::1', 6]).lookup })
    const log = await logged
    expect(log.map(([event]) => event)).toEqual(['lookup', 'connectionAttempt', 'connectionAttemptFailed', 'error'])
    expect(log.at(-1)?.[1]).toMatchObject({ name: 'Error', code: 'ENETUNREACH', errno: -101, syscall: 'connect', address: '2001:db8::1', port: 80, message: 'connect ENETUNREACH 2001:db8::1:80' })
  })

  it('gives each attempt but the last the attempt timeout, then abandons it for the next', async () => {
    vi.useFakeTimers()
    const { dial, dials } = broker((host) => host === '10.0.0.3' ? 'ok' : 'hang')
    const socket = shimSocket(dial)
    const log: Entry[] = []
    for (const event of EVENTS) socket.on(event, (...args: unknown[]) => { log.push([event, ...args.map((arg) => plain(arg))]) })
    socket.connect({ host: 'name.test', port: 80, autoSelectFamilyAttemptTimeout: 20, lookup: now(...listAnswer(['10.0.0.1', 4], ['10.0.0.2', 4], ['10.0.0.3', 4])) })
    await vi.advanceTimersByTimeAsync(19)
    expect(dials.map(({ host }) => host)).toEqual(['10.0.0.1'])
    await vi.advanceTimersByTimeAsync(1)
    expect(dials.map(({ host }) => host)).toEqual(['10.0.0.1', '10.0.0.2'])
    expect(dials[0]?.signal?.aborted).toBe(true)
    expect(dials[1]?.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(20)
    expect(dials.map(({ host }) => host)).toEqual(['10.0.0.1', '10.0.0.2', '10.0.0.3'])
    expect(log.filter(([event]) => event === 'connectionAttemptTimeout')).toEqual([
      ['connectionAttemptTimeout', '10.0.0.1', 80, 4], ['connectionAttemptTimeout', '10.0.0.2', 80, 4]
    ])
    expect(socket.remoteAddress).toBe('10.0.0.3')
  })

  it('raises a timeout under 10 ms to 10, takes the default when the option is absent, and gives the last attempt no limit', async () => {
    vi.useFakeTimers()
    setDefaultAutoSelectFamilyAttemptTimeout(300)
    const waits: number[] = []
    for (const extra of [{ autoSelectFamilyAttemptTimeout: 5 }, {}]) {
      const { dial, dials } = broker(() => 'hang')
      const socket = shimSocket(dial)
      socket.on('error', () => {})
      socket.connect({ host: 'name.test', port: 80, ...extra, lookup: now(...listAnswer(['10.0.0.1', 4], ['10.0.0.2', 4])) })
      await vi.advanceTimersByTimeAsync(1000)
      expect(dials).toHaveLength(2)
      waits.push((dials[1]?.at ?? 0) - (dials[0]?.at ?? 0))
      // The second attempt is the last: it stays pending however long it takes.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(socket.connecting).toBe(true)
      expect(dials[1]?.signal?.aborted).toBe(false)
      socket.destroy()
    }
    expect(waits).toEqual([10, 300])
  })

  it('stops at once when the socket is destroyed during an attempt, and dials nothing more', async () => {
    const { dial, dials } = broker(() => 'hang')
    const socket = shimSocket(dial)
    socket.connect({ host: 'name.test', port: 80, lookup: lookupAnswering(() => listAnswer(['10.0.0.1', 4], ['10.0.0.2', 4])).lookup })
    await vi.waitFor(() => { expect(dials).toHaveLength(1) })
    socket.destroy()
    await vi.waitFor(() => { expect(dials[0]?.signal?.aborted).toBe(true) })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(dials).toHaveLength(1)
  })

  it('hands a socket that connected after it was destroyed back to the browser', async () => {
    const fake = createFakeTcpSocket()
    let release: (() => void) | undefined
    const dial: NetDialFn = async () => await new Promise<TcpSocket>((resolve) => { release = () => { resolve(fake.socket) } })
    const socket = shimSocket(dial)
    socket.connect({ host: 'name.test', port: 80, lookup: lookupAnswering(() => listAnswer(['10.0.0.1', 4])).lookup })
    await vi.waitFor(() => { expect(release).toBeDefined() })
    socket.destroy()
    release?.()
    await vi.waitFor(() => { expect(fake.closed()).toBe(true) })
  })
})

describe('the lookup option and the options that go with it', () => {
  it('throws what Node throws for a lookup that is not a function, but only for a host that needs one', () => {
    const socket = shimSocket(broker().dial)
    expect(() => socket.connect({ host: 'name.test', port: 80, lookup: 'nope' })).toThrow(expect.objectContaining({
      name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "options.lookup" property must be of type function. Received type string (\'nope\')'
    }))
    expect(() => realConnect({ host: 'name.test', port: 80, lookup: 'nope' as unknown as never })).toThrow('The "options.lookup" property must be of type function. Received type string (\'nope\')')
    const literal = shimSocket(broker().dial)
    expect(() => literal.connect({ host: '127.0.0.1', port: 80, lookup: 'nope' })).not.toThrow()
    literal.destroy()
  })

  it('throws Node\'s errors for localAddress, localPort, autoSelectFamily and its timeout, before any lookup', async () => {
    const ports = await loopback()
    const bad: Array<Record<string, unknown>> = [
      { localAddress: 'abc' }, { localAddress: 5 }, { localPort: '45002' }, { autoSelectFamily: 'yes' },
      { autoSelectFamilyAttemptTimeout: 'x' }, { autoSelectFamilyAttemptTimeout: 0 }, { autoSelectFamilyAttemptTimeout: 1.5 }
    ]
    for (const extra of bad) {
      const shim = (): void => { const socket = shimSocket(broker().dial); socket.connect({ host: '127.0.0.1', port: ports.port, ...extra }) }
      const node = (): void => { realConnect({ host: '127.0.0.1', port: ports.port, ...extra } as { port: number }) }
      const caught = (call: () => unknown): unknown => { try { call() } catch (error) { return plain(error) } return 'no throw' }
      expect(caught(shim)).toEqual(caught(node))
      expect(caught(shim)).not.toBe('no throw')
    }
  })

  it('accepts a localPort and a localAddress, checks them, and sends the dial only the host, the port and the signal', async () => {
    const { dial, dials } = broker()
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'example.com', port: 80, localPort: 45001, localAddress: '127.0.0.1' })
    await logged
    expect(dials.map(({ at, ...asked }) => asked)).toEqual([{ host: 'example.com', port: 80, signal: expect.any(AbortSignal) }])
    for (const localPort of [0, NaN, -1, 70_000, 1.5]) {
      const again = shimSocket(broker().dial)
      expect(() => again.connect({ host: 'example.com', port: 80, localPort })).not.toThrow()
      again.destroy()
    }
  })

  it('makes a lookup that throws the error of the socket, where Node throws out of connect', async () => {
    const socket = shimSocket(broker().dial)
    const logged = record(socket)
    socket.connect({ host: 'name.test', port: 80, lookup: () => { throw new Error('thrown') } })
    const log = await logged
    expect(log.map(([event]) => event)).toEqual(['error'])
    expect((log[0]?.[1] as { message: string }).message).toBe('thrown')
  })

  it('ends a lookup that answers an empty list, or none, with the TypeError Node meets', async () => {
    const empty = shimSocket(broker().dial)
    const emptyLog = record(empty)
    empty.connect({ host: 'name.test', port: 80, lookup: lookupAnswering(() => [null, []]).lookup })
    expect(((await emptyLog).at(-1)?.[1] as { name: string, message: string })).toMatchObject({ name: 'TypeError', message: 'Cannot destructure property \'address\' of \'addresses[0]\' as it is undefined.' })
    const none = shimSocket(broker().dial)
    const noneLog = record(none)
    none.connect({ host: 'name.test', port: 80, lookup: lookupAnswering(() => [null]).lookup })
    expect(((await noneLog).at(-1)?.[1] as { name: string })).toMatchObject({ name: 'TypeError' })
  })
})

describe('a family with no lookup of the app\'s', () => {
  const answers = (hostname: string): readonly unknown[] => hostname === 'dual.test'
    ? [{ address: '93.184.216.34', family: 'IPv4' }, { address: '2606:2800:220:1::1', family: 'IPv6' }]
    : hostname === 'v4only.test' ? [{ address: '93.184.216.34', family: 'IPv4' }] : []
  const install = (denyLookup = false): { asked: string[] } => {
    const asked: string[] = []
    ;(globalThis as GlobalWithOrivon).orivon = {
      net: {
        lookup: async ({ hostname }: { hostname: string }) => {
          asked.push(hostname)
          if (denyLookup) throw Object.assign(new Error('denied'), { name: 'OrivonError', code: 'denied' })
          return answers(hostname)
        }
      },
      app: { grants: async () => [] }
    } as unknown as Orivon
    return { asked }
  }

  it('dials the address of that family the browser resolves the name to', async () => {
    const { asked } = install()
    for (const [family, address] of [[4, '93.184.216.34'], [6, '2606:2800:220:1::1'], ['IPv6', '2606:2800:220:1::1']] as const) {
      const { dial, dials } = broker()
      const socket = shimSocket(dial)
      const logged = record(socket)
      socket.connect({ host: 'dual.test', port: 443, family })
      const log = await logged
      expect(dials.map(({ host }) => host)).toEqual([address])
      expect(log.map(([event]) => event)).toEqual(['lookup', 'connectionAttempt', 'connect'])
      expect(log[0]).toEqual(['lookup', null, address, family === 4 ? 4 : 6, 'dual.test'])
    }
    expect(asked).toEqual(['dual.test', 'dual.test', 'dual.test'])
  })

  it('fails as Node fails for a name that has no address of that family, and dials nothing', async () => {
    install()
    const { dial, dials } = broker()
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'v4only.test', port: 443, family: 6 })
    const log = await logged
    expect(dials).toEqual([])
    expect(log.map(([event]) => event)).toEqual(['lookup', 'error'])
    expect(log[1]?.[1]).toMatchObject({ name: 'Error', code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', message: 'getaddrinfo ENOTFOUND v4only.test' })
  })

  it('goes on by the name when the grants name the host and refuse its address, as a connect without a family does', async () => {
    install()
    const { dial, dials } = broker((host) => host === 'dual.test' ? 'ok' : 'deny')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'dual.test', port: 443, family: 4 })
    await logged
    expect(dials.map(({ host }) => host)).toEqual(['93.184.216.34', 'dual.test'])
    expect(socket.remoteAddress).toBe('dual.test')
  })

  it('emits no connectionAttemptFailed for a refusal it goes on by the name: the connect is one attempt that reached the host', async () => {
    install()
    const { dial, dials } = broker((host) => host === 'dual.test' ? 'ok' : 'deny')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'dual.test', port: 443, family: 4 })
    const log = await logged
    expect(dials.map(({ host }) => host)).toEqual(['93.184.216.34', 'dual.test'])
    expect(log.map(([event]) => event)).toEqual(['lookup', 'connectionAttempt', 'connect'])
  })

  it('emits none when the name is refused too: the refusal of the name is the one error, after the one attempt', async () => {
    install()
    const { dial } = broker(() => 'deny')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'dual.test', port: 443, family: 4 })
    const log = await logged
    expect(log.map(([event]) => event)).toEqual(['lookup', 'connectionAttempt', 'error'])
    expect(log.at(-1)?.[1]).toMatchObject({ code: 'EACCES', address: 'dual.test' })
  })

  it('still emits it for a failure the name would not answer: an address that refuses the connection is a failed attempt', async () => {
    install()
    const { dial, dials } = broker(() => 'refuse')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'dual.test', port: 443, family: 4 })
    const log = await logged
    expect(dials.map(({ host }) => host)).toEqual(['93.184.216.34'])
    expect(log.map(([event]) => event)).toEqual(['lookup', 'connectionAttempt', 'connectionAttemptFailed', 'error'])
  })

  it('goes on by the name when the lookup itself is refused', async () => {
    install(true)
    const { dial, dials } = broker()
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'dual.test', port: 443, family: 4 })
    await logged
    expect(dials.map(({ host }) => host)).toEqual(['dual.test'])
  })

  it('reports a refusal of the name too, for the host the app asked for', async () => {
    install()
    const { dial, dials } = broker(() => 'deny')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'dual.test', port: 443, family: 4 })
    const log = await logged
    expect(dials.map(({ host }) => host)).toEqual(['93.184.216.34', 'dual.test'])
    expect(log.at(-1)?.[1]).toMatchObject({ code: 'EACCES', syscall: 'connect', address: 'dual.test', port: 443 })
  })

  it('does not go on by the name when the app\'s own lookup chose the address', async () => {
    const { dial, dials } = broker(() => 'deny')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: 'dual.test', port: 443, family: 4, lookup: lookupAnswering(() => [null, '93.184.216.34', 4]).lookup })
    const log = await logged
    expect(dials.map(({ host }) => host)).toEqual(['93.184.216.34'])
    expect(log.at(-1)?.[1]).toMatchObject({ code: 'EACCES', address: '93.184.216.34', port: 443 })
  })

  it('throws Node\'s error for a family that is none of 0, 4 and 6, when the shim\'s lookup is the one asked', async () => {
    install()
    for (const family of [5, 'x', '4', true, -1, 4.5]) {
      const ports = await loopback()
      const shim = (): void => { shimSocket(broker().dial).connect({ host: 'localhost', port: ports.port, family }) }
      const node = (): void => { realConnect({ host: 'localhost', port: ports.port, family } as unknown as { port: number }).on('error', () => {}).destroy() }
      const caught = (call: () => unknown): unknown => { try { call() } catch (error) { return plain(error) } return 'no throw' }
      expect(caught(shim)).toEqual(caught(node))
      expect(caught(shim)).toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
    }
    for (const family of [undefined, null, 0]) {
      const socket = shimSocket(broker().dial)
      expect(() => socket.connect({ host: 'localhost', port: 80, family })).not.toThrow()
      socket.destroy()
    }
  })

  it('takes the shim\'s own dns.lookup, passed as the lookup, for what a connect with none does', async () => {
    const { asked } = install()
    const byName = broker()
    const first = shimSocket(byName.dial)
    const firstLog = record(first)
    first.connect({ host: 'dual.test', port: 80, lookup: shimDnsLookup })
    await firstLog
    expect(byName.dials.map(({ host }) => host)).toEqual(['dual.test'])
    // Asked for the 'lookup' listener `record` adds; the dial is still by name.
    expect(asked).toEqual(['dual.test'])
    const pinned = broker()
    const second = shimSocket(pinned.dial)
    const secondLog = record(second)
    second.connect({ host: 'dual.test', port: 80, family: 4, lookup: shimDnsLookup })
    await secondLog
    expect(pinned.dials.map(({ host }) => host)).toEqual(['93.184.216.34'])
  })

  it('leaves a family that names an IP address host alone, and a name with no family to the browser', async () => {
    const { asked } = install()
    const literal = broker()
    const first = shimSocket(literal.dial)
    const firstLog = record(first)
    first.connect({ host: '127.0.0.1', port: 80, family: 6 })
    await firstLog
    const byName = broker()
    const second = shimSocket(byName.dial)
    const secondLog = record(second)
    second.connect({ host: 'dual.test', port: 80 })
    await secondLog
    expect(literal.dials.map(({ host }) => host)).toEqual(['127.0.0.1'])
    expect(byName.dials.map(({ host }) => host)).toEqual(['dual.test'])
    // The name alone is looked up, for the 'lookup' listener `record` adds; the literal asks nothing.
    expect(asked).toEqual(['dual.test'])
  })
})

describe('the app\'s own lookup, under a grant of the host name', () => {
  // A grant of `example.com:443` authorises the name and no address it resolves to: the stand-in refuses every address
  // and answers the name.
  const NAME = 'example.com'
  const VERSION_4 = '93.184.216.34'
  const VERSION_6 = '2606:2800:220:1::1'
  const install = (answer: () => unknown = () => [{ address: VERSION_4, family: 'IPv4' }, { address: VERSION_6, family: 'IPv6' }]): void => {
    ;(globalThis as GlobalWithOrivon).orivon = {
      net: { lookup: async () => answer() },
      app: { grants: async () => [] }
    } as unknown as Orivon
  }
  const grantOfName = (host: string): Verdict => host === NAME ? 'ok' : 'deny'

  async function connectWith (lookup: Lookup, extra: Record<string, unknown> = {}): Promise<{ log: Entry[], dials: string[], socket: Socket }> {
    const { dial, dials } = broker(grantOfName)
    const socket = shimSocket(dial)
    socket.on('error', () => {})
    const logged = record(socket)
    socket.connect({ host: NAME, port: 443, lookup, ...extra })
    return { log: await logged, dials: dials.map(({ host }) => host), socket }
  }

  it('goes on by the name when the address the lookup answered is one of the name\'s own, as a caching lookup answers', async () => {
    install()
    for (const extra of [{}, { autoSelectFamily: false }]) {
      const answer = extra.autoSelectFamily === false ? [null, VERSION_4, 4] : listAnswer([VERSION_4, 4])
      const { log, dials, socket } = await connectWith(later(...answer), extra)
      expect(dials).toEqual([VERSION_4, NAME])
      expect(socket.remoteAddress).toBe(NAME)
      expect(log.map(([event]) => event)).toEqual(['lookup', 'connectionAttempt', 'connect'])
    }
  })

  it('goes on by the name when every address of a list is one of the name\'s own, and reads an address however it is spelled', async () => {
    install()
    const { log, dials, socket } = await connectWith(later(...listAnswer([VERSION_4, 4], ['2606:2800:0220:0001:0000:0000:0000:0001', 6])))
    expect(dials).toEqual([VERSION_4, '2606:2800:0220:0001:0000:0000:0000:0001', NAME])
    expect(socket.remoteAddress).toBe(NAME)
    expect(log.map(([event]) => event)).toEqual(['lookup', 'lookup', 'connectionAttempt', 'connectionAttempt', 'connect'])
  })

  it('keeps failing for an address the name does not resolve to: a lookup that pins or redirects is refused, as any connect to that address', async () => {
    install()
    const { log, dials } = await connectWith(later(...listAnswer(['10.0.0.5', 4])))
    expect(dials).toEqual(['10.0.0.5'])
    expect(log.map(([event]) => event)).toEqual(['lookup', 'connectionAttempt', 'connectionAttemptFailed', 'error'])
    expect(log.at(-1)?.[1]).toMatchObject({ name: 'Error', code: 'EACCES', syscall: 'connect', address: '10.0.0.5', port: 443 })
  })

  it('keeps failing when only some of the addresses are the name\'s own', async () => {
    install()
    const { log, dials } = await connectWith(later(...listAnswer([VERSION_4, 4], ['10.0.0.5', 4])))
    expect(dials).toEqual([VERSION_4, '10.0.0.5'])
    expect(log.at(-1)?.[1]).toMatchObject({ name: 'AggregateError', code: 'EACCES' })
  })

  it('keeps failing when the name cannot be looked up to say what its addresses are', async () => {
    ;(globalThis as GlobalWithOrivon).orivon = {
      net: { lookup: async () => { throw Object.assign(new Error('denied'), { name: 'OrivonError', code: 'denied' }) } },
      app: { grants: async () => [] }
    } as unknown as Orivon
    const { log, dials } = await connectWith(later(...listAnswer([VERSION_4, 4])))
    expect(dials).toEqual([VERSION_4])
    expect(log.at(-1)?.[1]).toMatchObject({ code: 'EACCES', address: VERSION_4 })
    install(() => [])
    const none = await connectWith(later(...listAnswer([VERSION_4, 4])))
    expect(none.dials).toEqual([VERSION_4])
  })

  it('keeps failing for a failure that is no refusal: a refused connection is the connect\'s error', async () => {
    install()
    const { dial, dials } = broker(() => 'refuse')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: NAME, port: 443, lookup: later(...listAnswer([VERSION_4, 4])) })
    const log = await logged
    expect(dials.map(({ host }) => host)).toEqual([VERSION_4])
    expect(log.at(-1)?.[1]).toMatchObject({ code: 'ECONNREFUSED' })
  })

  it('reports the refusal of the name too, when the name is not covered either', async () => {
    install()
    const { dial, dials } = broker(() => 'deny')
    const socket = shimSocket(dial)
    const logged = record(socket)
    socket.connect({ host: NAME, port: 443, lookup: later(...listAnswer([VERSION_4, 4])) })
    const log = await logged
    expect(dials.map(({ host }) => host)).toEqual([VERSION_4, NAME])
    expect(log.at(-1)?.[1]).toMatchObject({ code: 'EACCES', address: NAME })
  })
})

describe('a TLS connect', () => {
  /** A TLS connect to `example.com` whose browser reaches `reached`, and how it went. */
  async function tlsConnect (lookup: (...args: any[]) => void, reached: string): Promise<{ dials: string[], outcome: string, closed: number }> {
    const dials: string[] = []
    let closed = 0
    const dial = (async (options: { host: string }) => {
      dials.push(options.host)
      return { id: 'tls', remoteAddress: reached, remotePort: 443, localAddress: '10.0.0.2', localPort: 1, closed: new Promise<void>(() => {}), close: async () => { closed++ }, readable: new ReadableStream(), writable: new WritableStream(), setNoDelay: async () => {}, setKeepAlive: async () => {} }
    }) as unknown as NetDialFn
    const socket = connectTls({ host: 'example.com', port: 443, lookup, [kDial]: dial })
    const outcome = await new Promise<string>((resolve) => {
      socket.once('secureConnect', () => { resolve('connected') })
      socket.once('error', (error: Error & { code?: string }) => { resolve(error.code ?? error.message) })
    })
    socket.destroy()
    return { dials, outcome, closed }
  }

  it('asks the app\'s lookup, and dials the name the certificate is verified for', async () => {
    const { lookup, calls } = lookupAnswering(() => [null, [{ address: '93.184.216.34', family: 4 }]])
    await expect(tlsConnect(lookup as never, '93.184.216.99')).resolves.toMatchObject({ dials: ['example.com'], outcome: 'connected' })
    expect(calls).toHaveLength(1)
  })

  it('ends with the lookup\'s error, with nothing dialled', async () => {
    const { lookup } = lookupAnswering(() => [Object.assign(new Error('not that one'), { code: 'REFUSED' })])
    await expect(tlsConnect(lookup as never, '93.184.216.34')).resolves.toMatchObject({ dials: [], outcome: 'REFUSED' })
  })

  it('is closed where the browser reached an inward address the lookup did not answer, and kept where it did', async () => {
    const outward = lookupAnswering(() => [null, [{ address: '93.184.216.34', family: 4 }]])
    for (const inward of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
      await expect(tlsConnect(outward.lookup as never, inward), inward).resolves.toMatchObject({ outcome: 'EACCES', closed: 1 })
    }
    const own = lookupAnswering(() => [null, [{ address: '192.168.1.1', family: 4 }]])
    await expect(tlsConnect(own.lookup as never, '192.168.1.1')).resolves.toMatchObject({ outcome: 'connected' })
  })
})
