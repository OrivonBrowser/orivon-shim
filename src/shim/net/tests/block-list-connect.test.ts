// The `blockList` option of a connect: which address is checked, when, and with what error. Each case that Node can
// answer on this machine's loopback runs Node's own `net.connect` beside the shim's socket, so what is asserted is
// Node's behaviour, measured on Node 24.11.1; the cases that need a second address, a name or a refusing browser run
// the shim only, against a stand-in for the browser's dial (`kDial`) and for `orivon.net.lookup`.

import { BlockList as NodeBlockList, Socket as RealSocketClass, connect as realConnect, createServer as createRealServer, type Server as RealServer, type Socket as RealSocket } from 'node:net'
import { connect as realTlsConnect } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { TcpSocket } from '../../../contracts/handles.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { asLinuxErrno } from '../../tests/support/linux-errno.js'
import { BlockList } from '../block-list.js'
import { isIP } from '../isip.js'
import { Socket, createConnectFactory, kDial, type NetDialFn } from '../socket.js'
import { connectTls } from '../tls.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Lookup = (host: string, options: Record<string, unknown>, callback: (...answer: unknown[]) => void) => void
type Verdict = 'ok' | 'refuse' | 'deny'
type Entry = unknown[]

const EVENTS = ['lookup', 'connectionAttempt', 'connectionAttemptFailed', 'connect', 'error', 'close'] as const

afterEach(() => { delete (globalThis as GlobalWithOrivon).orivon })

/** An error as an assertion compares it: the fields Node sets, and the errors an AggregateError holds. An error of the host's own Node (`fromHost`) has its errno as Node on Linux numbers it, the numbering the shim answers in. */
function plain (value: unknown, fromHost = false): unknown {
  if (!(value instanceof Error)) return value
  const error = value as Error & { code?: string, errno?: number, syscall?: string, address?: string, port?: number, errors?: Error[] }
  const fields: Record<string, unknown> = { name: error.constructor.name, message: error.message }
  for (const key of ['code', 'errno', 'syscall', 'address', 'port'] as const) if (error[key] !== undefined) fields[key] = error[key]
  if (fromHost && fields.errno !== undefined) fields.errno = asLinuxErrno(fields.code, fields.errno)
  if (error.errors !== undefined) fields.errors = error.errors.map((inner) => plain(inner, fromHost))
  return fields
}

/** The events of a socket until it closes, each as `[name, ...arguments]`; the close of a connection that went well is left out, since when the peer ends it is no part of what a connect does. */
async function record (socket: RealSocket | Socket): Promise<Entry[]> {
  const log: Entry[] = []
  const fromHost = socket instanceof RealSocketClass
  for (const event of EVENTS) socket.on(event, (...args: unknown[]) => { log.push([event, ...args.map((arg) => plain(arg, fromHost))]) })
  socket.on('data', () => {})
  await new Promise<void>((resolve) => {
    socket.once('connect', () => setTimeout(resolve, 5))
    socket.once('close', () => resolve())
  })
  return log.filter(([event, hadError]) => event !== 'close' || hadError === true)
}

const names = (log: Entry[]): unknown[] => log.map(([event]) => event)

/** A stand-in for the browser's dial: what each address answers, and what was asked of it. */
function broker (decide: (host: string) => Verdict = () => 'ok'): { dial: NetDialFn, dials: string[] } {
  const dials: string[] = []
  const failure = (code: string, platformCode?: string): Error => Object.assign(new Error(code), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })
  const dial: NetDialFn = async (options) => {
    dials.push(options.host)
    switch (decide(options.host)) {
      // The browser says which address it reached: the one it was given, or the one it picked for a name.
      case 'ok': return createFakeTcpSocket({ remoteAddress: isIP(options.host) === 0 ? '93.184.216.34' : options.host, remotePort: options.port }).socket as TcpSocket
      case 'refuse': throw failure('unreachable', 'ECONNREFUSED')
      case 'deny': throw failure('denied')
    }
  }
  return { dial, dials }
}

const shimSocket = (dial: NetDialFn): Socket => new Socket({ [kDial]: dial })

/** A lookup that answers `answer` in a later turn, as a resolver does: Node's own events of one that answers at once are over before a listener could hear them. */
const later = (...answer: unknown[]): Lookup => (_host, _options, callback) => { setImmediate(() => { callback(...answer) }) }

const listAnswer = (...addresses: Array<[string, number]>): unknown[] => [null, addresses.map(([address, family]) => ({ address, family }))]

/** The same addresses on a list of the shim and on one of Node's. */
function listsOf (...addresses: string[]): { shim: BlockList, node: NodeBlockList } {
  const shim = new BlockList()
  const node = new NodeBlockList()
  for (const address of addresses) {
    const family = address.includes(':') ? 'ipv6' : 'ipv4'
    shim.addAddress(address, family)
    node.addAddress(address, family)
  }
  return { shim, node }
}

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

/** The same connect run by Node and by the shim, each with its own list of `blocked`, and what each recorded. */
async function bothConnect (blocked: string[], options: (ports: { port: number }) => Record<string, unknown>, decide?: (host: string) => Verdict, port?: number): Promise<{ node: Entry[], shim: Entry[], dials: string[], socket: Socket, nodeSocket: RealSocket }> {
  const ports = await loopback()
  const usePort = port ?? ports.port
  const lists = listsOf(...blocked)
  const nodeSocket = realConnect({ ...options({ port: usePort }), blockList: lists.node } as never)
  const node = await record(nodeSocket)
  const { dial, dials } = broker(decide)
  const socket = createConnectFactory(dial)({ ...options({ port: usePort }), blockList: lists.shim })
  const shim = await record(socket)
  return { node, shim, dials, socket, nodeSocket }
}

describe('the blockList option, checked as Node checks it', () => {
  const bad: Array<[string, unknown]> = [
    ['a plain object', {}], ['an array', []], ['a number', 5], ['a string', 'x'], ['true', true], ['a bigint', 1n], ['a function', function named () {}],
    ['a class instance', new (class Other {})()], ['a date', new Date(0)], ['an object with a check method', { check: () => true }]
  ]
  const falsy: unknown[] = [undefined, null, false, 0, '', Number.NaN, 0n]

  /** What a call throws, as `[name, code, message]`, or `'no throw'`. */
  function thrownBy (call: () => unknown): unknown {
    try { call() } catch (error) { const { name, code, message } = error as { name: string, code?: string, message: string }; return [name, code, message] }
    return 'no throw'
  }

  it('throws ERR_INVALID_ARG_TYPE from connect for a value that is no BlockList, with the text Node gives', () => {
    const connect = createConnectFactory(broker().dial)
    for (const [, value] of bad) {
      const node = thrownBy(() => realConnect({ port: 1, host: '127.0.0.1', blockList: value } as never).on('error', () => {}).destroy())
      const shim = thrownBy(() => connect({ port: 1, host: '127.0.0.1', blockList: value }).on('error', () => {}).destroy())
      expect(node).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', expect.stringContaining('The "options.blockList" property must be an net.BlockList. Received')])
      expect(shim).toEqual(node)
    }
  })

  it('throws the same from the constructor of a Socket', () => {
    for (const [, value] of bad) {
      const node = thrownBy(() => new RealSocketClass({ blockList: value } as never))
      const shim = thrownBy(() => new Socket({ blockList: value }))
      expect(shim).toEqual(node)
      expect(shim).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', expect.any(String)])
    }
  })

  it('takes a falsy value as no option, and keeps no property for it', async () => {
    const { port } = await loopback()
    const connect = createConnectFactory(broker().dial)
    for (const value of falsy) {
      const nodeSocket = realConnect({ port, host: '127.0.0.1', blockList: value } as never)
      const shimSocketMade = connect({ port, host: '127.0.0.1', blockList: value })
      expect(Object.hasOwn(nodeSocket, 'blockList')).toBe(false)
      expect(Object.hasOwn(shimSocketMade, 'blockList')).toBe(false)
      nodeSocket.on('error', () => {}).destroy()
      shimSocketMade.on('error', () => {}).destroy()
    }
  })

  it('keeps the list as the property blockList of the socket, and reads the property again at each connect', async () => {
    const { shim } = listsOf('127.0.0.1')
    expect(createConnectFactory(broker().dial)({ port: 80, host: '10.0.0.1', blockList: shim }).on('error', () => {}).blockList).toBe(shim)
    expect(new Socket({ blockList: shim }).blockList).toBe(shim)
    expect(Object.hasOwn(new Socket(), 'blockList')).toBe(false)

    const { dial, dials } = broker()
    const assigned = shimSocket(dial)
    assigned.blockList = shim
    const log = await (async () => { const logged = record(assigned); assigned.connect(80, '127.0.0.1'); return await logged })()
    expect(names(log)).toEqual(['error', 'close'])
    expect(dials).toEqual([])

    // A property set back to null is no list, as optional chaining reads it in Node.
    const cleared = shimSocket(dial)
    cleared.blockList = null as never
    await (async () => { const logged = record(cleared); cleared.connect(80, '127.0.0.1'); return await logged })()
    expect(dials).toEqual(['127.0.0.1'])
  })
})

describe('a connect to an IP address the list holds', () => {
  it('ends with ERR_IP_BLOCKED before any dial, the error and the socket as Node leaves them', async () => {
    const { node, shim, dials, socket, nodeSocket } = await bothConnect(['127.0.0.1'], ({ port }) => ({ host: '127.0.0.1', port }))
    expect(node.at(-2)).toEqual(['error', { name: 'Error', message: 'IP(127.0.0.1) is blocked by net.BlockList', code: 'ERR_IP_BLOCKED' }])
    expect(shim.at(-2)).toEqual(node.at(-2))
    // The close follows with hadError, and no connect ever came.
    expect(shim.at(-1)).toEqual(['close', true])
    expect(node.at(-1)).toEqual(['close', true])
    expect(names(shim)).not.toContain('connect')
    expect(dials).toEqual([])
    for (const state of [socket, nodeSocket]) {
      expect(state.destroyed).toBe(true)
      expect(state.connecting).toBe(false)
      expect(state.remoteAddress).toBeUndefined()
      expect(state.readyState).toBe('closed')
    }
  })

  it('does not call the connect callback, and leaves the connect to every address the list does not hold', async () => {
    const { shim: shimList } = listsOf('127.0.0.1')
    const { dial, dials } = broker()
    const called: string[] = []
    const socket = createConnectFactory(dial)({ host: '127.0.0.1', port: 80, blockList: shimList }, () => { called.push('blocked') })
    await record(socket)
    expect(called).toEqual([])
    expect(dials).toEqual([])

    const other = createConnectFactory(dial)({ host: '127.0.0.2', port: 80, blockList: shimList }, () => { called.push('allowed') })
    await record(other)
    expect(called).toEqual(['allowed'])
    expect(dials).toEqual(['127.0.0.2'])
  })

  it('checks the address as a rule matches it: a subnet, a range, an IPv6 address, and the IPv4-mapped form of an IPv4 one', async () => {
    const lists = new BlockList()
    lists.addSubnet('10.1.0.0', 16)
    lists.addRange('192.168.1.10', '192.168.1.20')
    lists.addAddress('2001:db8::7', 'ipv6')
    lists.addAddress('::ffff:172.16.0.9', 'ipv6')
    const { dial, dials } = broker()
    const connect = createConnectFactory(dial)
    const outcomes: Array<[string, boolean]> = []
    for (const host of ['10.1.2.3', '10.2.2.3', '192.168.1.15', '192.168.1.21', '2001:db8::7', '2001:db8::8', '172.16.0.9', '::ffff:172.16.0.9']) {
      const before = dials.length
      const log = await record(connect({ host, port: 80, blockList: lists }))
      outcomes.push([host, dials.length === before])
      if (dials.length === before) expect(log.find(([event]) => event === 'error')?.[1]).toMatchObject({ code: 'ERR_IP_BLOCKED', message: `IP(${host}) is blocked by net.BlockList` })
    }
    expect(outcomes).toEqual([
      ['10.1.2.3', true], ['10.2.2.3', false], ['192.168.1.15', true], ['192.168.1.21', false],
      ['2001:db8::7', true], ['2001:db8::8', false], ['172.16.0.9', true], ['::ffff:172.16.0.9', true]
    ])
  })

  it('ignores a list assigned to a TLS socket made by tls.connect, as Node does: the option is neither checked nor honoured there', async () => {
    const { shim, node } = listsOf('127.0.0.1')
    const { deadPort } = await loopback()
    // Node: the connect goes out and fails as any connect to a closed port does, never with ERR_IP_BLOCKED.
    const nodeSocket = realTlsConnect({ host: '127.0.0.1', port: deadPort, blockList: node } as never)
    const nodeLog = await record(nodeSocket as unknown as RealSocket)
    expect(nodeLog.find(([event]) => event === 'error')?.[1]).toMatchObject({ code: 'ECONNREFUSED' })
    expect((nodeSocket as unknown as { blockList?: unknown }).blockList).toBeUndefined()

    const nodeInvalid = realTlsConnect({ host: '127.0.0.1', port: deadPort, blockList: 5 } as never)
    nodeInvalid.on('error', () => {}).destroy()

    const dialed: string[] = []
    const dial = (async (options: { host: string }) => { dialed.push(options.host); throw Object.assign(new Error('refused'), { name: 'OrivonError', code: 'unreachable', platformCode: 'ECONNREFUSED' }) }) as never
    const socket = connectTls({ host: '127.0.0.1', port: 443, blockList: shim, [kDial]: dial })
    const log = await record(socket)
    expect(dialed).toEqual(['127.0.0.1'])
    expect(log.find(([event]) => event === 'error')?.[1]).toMatchObject({ code: 'ECONNREFUSED' })
    expect(socket.blockList).toBeUndefined()
    const invalid = connectTls({ host: '127.0.0.1', port: 443, blockList: 5, [kDial]: dial })
    invalid.on('error', () => {}).destroy()
    expect(invalid.blockList).toBeUndefined()
  })
})

describe('a connect that names its own lookup, under a list', () => {
  const one = (address: string, family = 4): unknown[] => listAnswer([address, family])

  it('refuses a lone address after its connectionAttempt, with no connectionAttemptFailed and no dial', async () => {
    const { node, shim, dials } = await bothConnect(['127.0.0.1'], ({ port }) => ({ host: 'name.test', port, lookup: later(...one('127.0.0.1')) }))
    expect(names(node)).toEqual(['lookup', 'connectionAttempt', 'error', 'close'])
    expect(shim).toEqual(node)
    expect(dials).toEqual([])
  })

  it('refuses the address a lookup of one answer gives when the connect asks for one (autoSelectFamily off)', async () => {
    const { node, shim, dials } = await bothConnect(['127.0.0.1'], ({ port }) => ({ host: 'name.test', port, autoSelectFamily: false, lookup: later(null, '127.0.0.1', 4) }))
    expect(names(node)).toEqual(['lookup', 'connectionAttempt', 'error', 'close'])
    expect(shim).toEqual(node)
    expect(dials).toEqual([])
  })

  it('skips a listed address among several as a failed attempt that was never made, and connects to the next', async () => {
    const { node, shim, dials, socket, nodeSocket } = await bothConnect(['127.0.0.2'], ({ port }) => ({ host: 'name.test', port, lookup: later(...listAnswer(['127.0.0.2', 4], ['127.0.0.1', 4])) }))
    expect(names(node)).toEqual(['lookup', 'lookup', 'connectionAttemptFailed', 'connectionAttempt', 'connect'])
    expect(shim).toEqual(node)
    expect(node[2]).toEqual(['connectionAttemptFailed', '127.0.0.2', expect.any(Number), 4, { name: 'Error', message: 'IP(127.0.0.2) is blocked by net.BlockList', code: 'ERR_IP_BLOCKED' }])
    expect(dials).toEqual(['127.0.0.1'])
    expect(socket.autoSelectFamilyAttemptedAddresses).toEqual(nodeSocket.autoSelectFamilyAttemptedAddresses)
    expect(socket.autoSelectFamilyAttemptedAddresses).toHaveLength(1)
  })

  it('fails with the error of every address when each is listed or fails, an AggregateError carrying the first error\'s code, and lists no address it did not try', async () => {
    const every = await bothConnect(['127.0.0.1', '127.0.0.2'], ({ port }) => ({ host: 'name.test', port, lookup: later(...listAnswer(['127.0.0.1', 4], ['127.0.0.2', 4])) }))
    expect(names(every.node)).toEqual(['lookup', 'lookup', 'connectionAttemptFailed', 'connectionAttemptFailed', 'error', 'close'])
    expect(every.shim).toEqual(every.node)
    expect(every.node.at(-2)?.[1]).toMatchObject({ name: 'AggregateError', code: 'ERR_IP_BLOCKED', errors: [{ code: 'ERR_IP_BLOCKED' }, { code: 'ERR_IP_BLOCKED' }] })
    expect(every.dials).toEqual([])
    expect(every.socket.autoSelectFamilyAttemptedAddresses).toEqual([])
    expect(every.nodeSocket.autoSelectFamilyAttemptedAddresses).toEqual([])

    // The address that refuses is 127.0.0.1, the only loopback address every host answers on: macOS routes no other address of 127/8.
    const { deadPort } = await loopback()
    const mixed = await bothConnect(['127.0.0.2'], ({ port }) => ({ host: 'name.test', port, lookup: later(...listAnswer(['127.0.0.1', 4], ['127.0.0.2', 4])) }), (host) => host === '127.0.0.1' ? 'refuse' : 'ok', deadPort)
    expect(names(mixed.node)).toEqual(['lookup', 'lookup', 'connectionAttempt', 'connectionAttemptFailed', 'connectionAttemptFailed', 'error', 'close'])
    expect(mixed.shim).toEqual(mixed.node)
    expect(mixed.node.at(-2)?.[1]).toMatchObject({ name: 'AggregateError', code: 'ECONNREFUSED', errors: [{ code: 'ECONNREFUSED' }, { code: 'ERR_IP_BLOCKED' }] })
    expect(mixed.dials).toEqual(['127.0.0.1'])
  })

  it('checks each address of the family it was answered in', async () => {
    const lists = new BlockList()
    lists.addAddress('2001:db8::1', 'ipv6')
    const { dial, dials } = broker()
    const socket = createConnectFactory(dial)({ host: 'name.test', port: 80, blockList: lists, lookup: later(...listAnswer(['2001:db8::1', 6], ['10.0.0.1', 4])) })
    const log = await record(socket)
    expect(names(log)).toEqual(['lookup', 'lookup', 'connectionAttemptFailed', 'connectionAttempt', 'connect'])
    expect(dials).toEqual(['10.0.0.1'])
  })
})

describe('a connect to a name, under a list', () => {
  /** The addresses each name resolves to, as orivon.net.lookup answers them; `asked` records every name it was asked. */
  const install = (answers: Record<string, ReadonlyArray<{ address: string, family: 'IPv4' | 'IPv6' }>>, failure?: Error): { asked: string[] } => {
    const asked: string[] = []
    ;(globalThis as GlobalWithOrivon).orivon = {
      net: {
        lookup: async ({ hostname }: { hostname: string }) => {
          asked.push(hostname)
          if (failure !== undefined) throw failure
          return answers[hostname] ?? []
        }
      },
      app: { grants: async () => [] }
    } as unknown as Orivon
    return { asked }
  }
  const v4 = (address: string): { address: string, family: 'IPv4' } => ({ address, family: 'IPv4' })
  const v6 = (address: string): { address: string, family: 'IPv6' } => ({ address, family: 'IPv6' })
  const denied = (): Error => Object.assign(new Error('denied'), { name: 'OrivonError', code: 'denied' })

  async function connectTo (host: string, blocked: string[], decide?: (host: string) => Verdict, extra: Record<string, unknown> = {}): Promise<{ log: Entry[], dials: string[], socket: Socket }> {
    const { dial, dials } = broker(decide)
    const socket = createConnectFactory(dial)({ host, port: 443, blockList: listsOf(...blocked).shim, ...extra })
    return { log: await record(socket), dials, socket }
  }

  it('dials the name as it stands when the list holds none of its addresses, as a connect with no list does, with no event of its own', async () => {
    const { asked } = install({ 'a.test': [v4('93.184.216.34'), v6('2606:2800:220:1::1')] })
    const { log, dials, socket } = await connectTo('a.test', ['10.0.0.1'])
    expect(dials).toEqual(['a.test'])
    expect(names(log)).toEqual(['connect'])
    expect(socket.remoteAddress).toBe('93.184.216.34')
    expect(asked).toEqual(['a.test'])
  })

  it('looks every address of the name up, whatever family the connect would dial first', async () => {
    install({ 'dual.test': [v4('93.184.216.34'), v6('2606:2800:220:1::1')] })
    const { dials } = await connectTo('dual.test', ['2606:2800:220:1::1'], undefined, { autoSelectFamily: false })
    // A connect that asks for one address looks at the first, which the list does not hold, but the browser may pick the second: so the name is not dialled.
    expect(dials).toEqual(['93.184.216.34'])
  })

  it('refuses a name whose only address is listed, with Node\'s lookup event, attempt and error, and dials nothing', async () => {
    install({ 'a.test': [v4('93.184.216.34')] })
    const { log, dials, socket } = await connectTo('a.test', ['93.184.216.34'])
    expect(dials).toEqual([])
    expect(log).toEqual([
      ['lookup', null, '93.184.216.34', 4, 'a.test'],
      ['connectionAttempt', '93.184.216.34', 443, 4],
      ['error', { name: 'Error', message: 'IP(93.184.216.34) is blocked by net.BlockList', code: 'ERR_IP_BLOCKED' }],
      ['close', true]
    ])
    expect(socket.destroyed).toBe(true)
  })

  it('refuses a name whose every address is listed with an AggregateError of ERR_IP_BLOCKED', async () => {
    install({ 'a.test': [v4('93.184.216.34'), v6('2606:2800:220:1::1')] })
    const { log, dials, socket } = await connectTo('a.test', ['93.184.216.34', '2606:2800:220:1::1'])
    expect(dials).toEqual([])
    expect(log.at(-2)?.[1]).toMatchObject({ name: 'AggregateError', code: 'ERR_IP_BLOCKED', errors: [{ code: 'ERR_IP_BLOCKED', message: 'IP(93.184.216.34) is blocked by net.BlockList' }, { code: 'ERR_IP_BLOCKED', message: 'IP(2606:2800:220:1::1) is blocked by net.BlockList' }] })
    expect(socket.autoSelectFamilyAttemptedAddresses).toEqual([])
  })

  it('never dials the name when one of its addresses is listed: it dials the others by their address, as Node tries them', async () => {
    install({ 'a.test': [v4('93.184.216.34'), v4('93.184.216.35')] })
    const { log, dials, socket } = await connectTo('a.test', ['93.184.216.34'])
    expect(dials).toEqual(['93.184.216.35'])
    expect(names(log)).toEqual(['lookup', 'lookup', 'connectionAttemptFailed', 'connectionAttempt', 'connect'])
    expect(socket.remoteAddress).toBe('93.184.216.35')
  })

  it('does not go on by the name when the grants refuse the address that is left: the browser would pick an address of its own, so the refusal is the connect\'s', async () => {
    install({ 'a.test': [v4('93.184.216.34'), v4('93.184.216.35')] })
    const { log, dials } = await connectTo('a.test', ['93.184.216.34'], (host) => host === 'a.test' ? 'ok' : 'deny')
    expect(dials).toEqual(['93.184.216.35'])
    expect(log.at(-2)?.[1]).toMatchObject({ name: 'AggregateError', errors: [{ code: 'ERR_IP_BLOCKED' }, { code: 'EACCES' }] })
  })

  it('goes on by the name when the lookup is refused, fails or answers nothing: the browser resolves it as without a list, and its pick is checked once connected', async () => {
    install({}, denied())
    const refused = await connectTo('a.test', ['10.0.0.1'])
    expect(refused.dials).toEqual(['a.test'])
    expect(names(refused.log)).toEqual(['connect'])

    install({}, Object.assign(new Error('no route to the resolver'), { code: 'EAI_AGAIN' }))
    const failed = await connectTo('a.test', ['10.0.0.1'])
    expect(failed.dials).toEqual(['a.test'])
    expect(names(failed.log)).toEqual(['connect'])

    // `orivon.net.lookup` answers nothing for a name whose every address it hides: the shim's lookup reads that as ENOTFOUND.
    install({ 'a.test': [] })
    const missing = await connectTo('a.test', ['10.0.0.1'])
    expect(missing.dials).toEqual(['a.test'])
    expect(names(missing.log)).toEqual(['connect'])
  })

  it('goes on by the name when the lookup of a family is refused, and checks the pick once connected', async () => {
    install({}, denied())
    const clean = await connectTo('dual.test', ['10.0.0.1'], undefined, { family: 4 })
    expect(clean.dials).toEqual(['dual.test'])
    expect(names(clean.log)).toEqual(['lookup', 'connect'])

    install({}, denied())
    const { dial, dials, handles } = pickingBroker(() => '10.0.0.1')
    const socket = createConnectFactory(dial)({ host: 'dual.test', port: 443, family: 4, blockList: listsOf('10.0.0.1').shim })
    const log = await record(socket)
    expect(dials).toEqual(['dual.test'])
    expect(log.at(-2)?.[1]).toMatchObject({ code: 'ERR_IP_BLOCKED', message: 'IP(10.0.0.1) is blocked by net.BlockList' })
    expect(handles[0]?.closed()).toBe(true)
  })

  it('dials only by address when the connect names a family, and does not go on by the name when the grants refuse the address', async () => {
    install({ 'dual.test': [v4('93.184.216.34'), v6('2606:2800:220:1::1')] })
    const clean = await connectTo('dual.test', ['2606:2800:220:1::1'], undefined, { family: 4 })
    expect(clean.dials).toEqual(['93.184.216.34'])

    const listed = await connectTo('dual.test', ['93.184.216.34'], undefined, { family: 4 })
    expect(listed.dials).toEqual([])
    expect(listed.log.at(-2)?.[1]).toMatchObject({ code: 'ERR_IP_BLOCKED' })

    const refused = await connectTo('dual.test', ['2606:2800:220:1::1'], (host) => host === 'dual.test' ? 'ok' : 'deny', { family: 4 })
    expect(refused.dials).toEqual(['93.184.216.34'])
    expect(refused.log.at(-2)?.[1]).toMatchObject({ code: 'EACCES' })
  })

  it('stays as it was for a connect with no list: a refused address still goes on by the name', async () => {
    install({ 'dual.test': [v4('93.184.216.34')] })
    const { dial, dials } = broker((host) => host === 'dual.test' ? 'ok' : 'deny')
    const socket = createConnectFactory(dial)({ host: 'dual.test', port: 443, family: 4 })
    await record(socket)
    expect(dials).toEqual(['93.184.216.34', 'dual.test'])
  })
})

/** A stand-in for the browser that dials a name and connects to the address `lands` says, and keeps every handle it made. */
function pickingBroker (lands: (host: string) => string): { dial: NetDialFn, dials: string[], handles: Array<ReturnType<typeof createFakeTcpSocket>> } {
  const dials: string[] = []
  const handles: Array<ReturnType<typeof createFakeTcpSocket>> = []
  const dial: NetDialFn = async (options) => {
    dials.push(options.host)
    const fake = createFakeTcpSocket({ remoteAddress: lands(options.host), remotePort: options.port })
    handles.push(fake)
    return fake.socket as TcpSocket
  }
  return { dial, dials, handles }
}

describe('a name the browser dials, under a list: the address it picked is checked once connected', () => {
  const install = (answers: Record<string, ReadonlyArray<{ address: string, family: 'IPv4' | 'IPv6' }>>): void => {
    ;(globalThis as GlobalWithOrivon).orivon = {
      net: { lookup: async ({ hostname }: { hostname: string }) => answers[hostname] ?? [] },
      app: { grants: async () => [] }
    } as unknown as Orivon
  }
  const v4 = (address: string): { address: string, family: 'IPv4' } => ({ address, family: 'IPv4' })

  /** One connect to `host` under a list holding `blocked`, with the connect callback recorded. */
  async function connectTo (host: string, blocked: string[], lands: (host: string) => string, subnets: Array<[string, number]> = []): Promise<{ log: Entry[], dials: string[], handles: ReturnType<typeof pickingBroker>['handles'], socket: Socket, called: string[] }> {
    const { dial, dials, handles } = pickingBroker(lands)
    const list = listsOf(...blocked).shim
    for (const [network, prefix] of subnets) list.addSubnet(network, prefix)
    const called: string[] = []
    const socket = createConnectFactory(dial)({ host, port: 8080, blockList: list }, () => { called.push('connect') })
    return { log: await record(socket), dials, handles, socket, called }
  }

  const blockedAt = (address: string): Entry => ['error', { name: 'Error', message: `IP(${address}) is blocked by net.BlockList`, code: 'ERR_IP_BLOCKED' }]

  it('closes the handle of a listed pick and ends with ERR_IP_BLOCKED, with no connect, no callback and no remote address', async () => {
    // The shim's lookup sees one clean address; the browser's dial lands on another the list holds.
    install({ 'rebind.test': [v4('93.184.216.34')] })
    const { log, dials, handles, socket, called } = await connectTo('rebind.test', ['10.0.0.7'], () => '10.0.0.7')
    expect(dials).toEqual(['rebind.test'])
    expect(log).toEqual([blockedAt('10.0.0.7'), ['close', true]])
    expect(handles).toHaveLength(1)
    expect(handles[0]?.closed()).toBe(true)
    expect(called).toEqual([])
    expect(socket.destroyed).toBe(true)
    expect(socket.remoteAddress).toBeUndefined()
    expect(socket.readyState).toBe('closed')
  })

  it('catches the private answer `orivon.net.lookup` hides: the shim sees only the public one, a literal grant lets the browser reach the other', async () => {
    install({ 'nas.test': [v4('93.184.216.34')] })
    const { log, dials, handles } = await connectTo('nas.test', [], () => '192.168.1.50', [['192.168.0.0', 16]])
    expect(dials).toEqual(['nas.test'])
    expect(log).toEqual([blockedAt('192.168.1.50'), ['close', true]])
    expect(handles[0]?.closed()).toBe(true)
  })

  it('catches a pick when the lookup failed or answered nothing, which now goes on by the name', async () => {
    install({ 'nas.test': [] })
    const { log, dials } = await connectTo('nas.test', ['192.168.1.50'], () => '192.168.1.50')
    expect(dials).toEqual(['nas.test'])
    expect(log).toEqual([blockedAt('192.168.1.50'), ['close', true]])
  })

  // Through a proxy or a tunnel the name is looked up at the far end, and the browser may have no address to report.
  it.each(['rebind.test', ''])('fails a connect by name whose reached address the browser reports as %j', async (reported) => {
    install({ 'rebind.test': [v4('93.184.216.34')] })
    const { log, handles, called } = await connectTo('rebind.test', ['10.0.0.7'], () => reported)
    expect(log).toEqual([blockedAt('rebind.test'), ['close', true]])
    expect(handles[0]?.closed()).toBe(true)
    expect(called).toEqual([])
  })

  it('leaves such a connect alone under a list that holds nothing, and one to an address it has already checked', async () => {
    install({ 'rebind.test': [v4('93.184.216.34')] })
    expect(names((await connectTo('rebind.test', [], () => 'rebind.test')).log)).toEqual(['connect'])
    expect(names((await connectTo('93.184.216.34', ['10.0.0.7'], () => '')).log)).toEqual(['connect'])
  })

  it('checks the pick in its own family, an IPv6 one by an IPv6 rule and a mapped IPv4 one by the IPv4 rule', async () => {
    install({ 'dual.test': [v4('93.184.216.34')] })
    const v6 = await connectTo('dual.test', ['2001:db8::7'], () => '2001:db8::7')
    expect(v6.log).toEqual([blockedAt('2001:db8::7'), ['close', true]])
    const mapped = await connectTo('dual.test', ['10.9.9.9'], () => '::ffff:10.9.9.9')
    expect(mapped.log).toEqual([blockedAt('::ffff:10.9.9.9'), ['close', true]])
  })

  it('leaves a pick the list does not hold alone: the connect is made, with the pick as its remote address', async () => {
    install({ 'dual.test': [v4('93.184.216.34')] })
    const { log, socket, called, handles } = await connectTo('dual.test', ['10.0.0.7'], () => '93.184.216.35')
    expect(names(log)).toEqual(['connect'])
    expect(called).toEqual(['connect'])
    expect(socket.remoteAddress).toBe('93.184.216.35')
    expect(handles[0]?.closed()).toBe(false)
  })

  it('checks nothing for a connect with no list: whatever the browser picked is the remote address', async () => {
    install({ 'dual.test': [v4('93.184.216.34')] })
    const { dial, dials } = pickingBroker(() => '10.0.0.7')
    const socket = createConnectFactory(dial)({ host: 'dual.test', port: 8080 })
    // 'lookup' names the address resolved before the dial, then the other one the browser reached.
    expect(names(await record(socket))).toEqual(['lookup', 'lookup', 'connect'])
    expect(dials).toEqual(['dual.test'])
    expect(socket.remoteAddress).toBe('10.0.0.7')
  })
})

describe('localhost, under a list: the browser dials both loopback addresses and uses whichever answers', () => {
  const install = (): void => {
    ;(globalThis as GlobalWithOrivon).orivon = { net: { lookup: async () => [] }, app: { grants: async () => [] } } as unknown as Orivon
  }

  async function connectTo (host: string, blocked: string[], lands: (host: string) => string): Promise<{ log: Entry[], dials: string[], called: string[] }> {
    install()
    const { dial, dials } = pickingBroker(lands)
    const called: string[] = []
    const socket = createConnectFactory(dial)({ host, port: 8080, blockList: listsOf(...blocked).shim }, () => { called.push('connect') })
    return { log: await record(socket), dials, called }
  }

  it('refuses a name when the list holds only ::1 and the browser would land on it: ERR_IP_BLOCKED, no connect, nothing dialled', async () => {
    const { log, dials, called } = await connectTo('localhost', ['::1'], () => '::1')
    expect(names(log)).toEqual(['lookup', 'connectionAttempt', 'error', 'close'])
    expect(log[0]).toEqual(['lookup', null, '::1', 6, 'localhost'])
    expect(log[1]).toEqual(['connectionAttempt', '::1', 8080, 6])
    expect(log[2]).toEqual(['error', { name: 'Error', message: 'IP(::1) is blocked by net.BlockList', code: 'ERR_IP_BLOCKED' }])
    expect(dials).toEqual([])
    expect(called).toEqual([])
  })

  it('refuses it the same for 127.0.0.1, which the shim\'s own lookup answers', async () => {
    const { log, dials } = await connectTo('localhost', ['127.0.0.1'], () => '127.0.0.1')
    expect(names(log)).toEqual(['lookup', 'connectionAttempt', 'error', 'close'])
    expect(log[0]).toEqual(['lookup', null, '127.0.0.1', 4, 'localhost'])
    expect(log[2]).toEqual(['error', { name: 'Error', message: 'IP(127.0.0.1) is blocked by net.BlockList', code: 'ERR_IP_BLOCKED' }])
    expect(dials).toEqual([])
  })

  it('reads the name as the browser does: case, a trailing dot and a range or subnet that holds a loopback address', async () => {
    for (const host of ['LocalHost', 'localhost.']) {
      const { log, dials } = await connectTo(host, ['::1'], () => '::1')
      expect(log.find(([event]) => event === 'error')?.[1]).toMatchObject({ code: 'ERR_IP_BLOCKED', message: 'IP(::1) is blocked by net.BlockList' })
      expect(dials).toEqual([])
    }
    install()
    const list = new BlockList()
    list.addSubnet('127.0.0.0', 8)
    const { dial, dials } = pickingBroker(() => '127.0.0.1')
    const socket = createConnectFactory(dial)({ host: 'localhost', port: 8080, blockList: list })
    expect(names(await record(socket))).toEqual(['lookup', 'connectionAttempt', 'error', 'close'])
    expect(dials).toEqual([])
  })

  it('dials the name as it stands when the list holds neither loopback address', async () => {
    const { log, dials, called } = await connectTo('localhost', ['10.0.0.1', '2001:db8::1'], () => '127.0.0.1')
    expect(names(log)).toEqual(['connect'])
    expect(dials).toEqual(['localhost'])
    expect(called).toEqual(['connect'])
  })

  it('refuses the loopback address the browser landed on, if it ever differs from the two it is known to dial', async () => {
    // A pick the shim does not know (an unusual resolver): the check once connected catches it where the screen could not.
    const { log, dials } = await connectTo('localhost', ['127.0.0.2'], () => '127.0.0.2')
    expect(dials).toEqual(['localhost'])
    expect(log.find(([event]) => event === 'error')?.[1]).toMatchObject({ code: 'ERR_IP_BLOCKED', message: 'IP(127.0.0.2) is blocked by net.BlockList' })
  })
})
