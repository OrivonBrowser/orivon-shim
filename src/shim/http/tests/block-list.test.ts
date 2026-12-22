// The `blockList` option of the http and https modules: which of them take it, and what each does with it. Each case
// that Node can answer on this machine's loopback runs Node's own module beside the shim's, so what is asserted is
// Node's behaviour, measured on Node 24.11.1: `http.request` and `http.get` hand the option to the socket they open
// (`ERR_IP_BLOCKED` for a listed address, `ERR_INVALID_ARG_TYPE` out of the call for a value that is no `net.BlockList`),
// the agent's own options override the request's, `https.request` and `http.createServer` ignore it, and
// `https.createServer` is a `tls.Server`, which takes it as `net.createServer` does.

import { createServer as createRealHttpServer, get as realGet, request as realRequest, Agent as RealAgent, type Server as RealServer } from 'node:http'
import { createServer as createRealHttpsServer } from 'node:https'
import { BlockList as NodeBlockList } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { BlockList } from '../../net/block-list.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { installFakeSecureOrivon } from '../../tests/support/fake-secure-orivon.js'
import { fetchFrom, startServer, stopServers } from '../../tests/support/http-server-harness.js'
import { Agent } from '../agent.js'
import { createHttpModule } from '../client.js'
import * as shimHttps from '../https.js'
import { kDial, type NetDialFn } from '../../net/socket.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  await stopServers()
  for (const server of realServers.splice(0)) await new Promise<void>((resolve) => { server.close(() => resolve()) })
})

const realServers: RealServer[] = []

// Node's typings do not know the option, which its runtime takes.
const nodeGet = (options: Record<string, unknown>): ReturnType<typeof realGet> => realGet(options as never)
const nodeRequest = (options: Record<string, unknown>): ReturnType<typeof realRequest> => realRequest(options as never)
const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** What a call throws, as `[name, code, message]`, or `'no throw'`; a request it returns is destroyed, its own error ignored. */
function thrownBy (call: () => unknown): unknown {
  try {
    const made = call() as { on?: (event: string, listener: () => void) => unknown, destroy?: () => void } | undefined
    made?.on?.('error', () => {})
    made?.destroy?.()
  } catch (error) { const { name, code, message } = error as { name: string, code?: string, message: string }; return [name, code, message] }
  return 'no throw'
}

/** The same address on a list of the shim and on one of Node's. */
function listsOf (address: string): { shim: BlockList, node: NodeBlockList } {
  const shim = new BlockList()
  const node = new NodeBlockList()
  shim.addAddress(address)
  node.addAddress(address)
  return { shim, node }
}

async function realLoopback (): Promise<number> {
  const server = createRealHttpServer((_req, res) => { res.end('hi') })
  realServers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as { port: number }).port
}

/** How a request ends: its error as `[name, code, message]`, or the status of its response. */
async function outcomeOf (start: () => unknown): Promise<unknown> {
  return await new Promise((resolve) => {
    let request: { on: (event: string, listener: (...args: never[]) => void) => unknown }
    try { request = start() as typeof request } catch (error) { const { name, code, message } = error as { name: string, code?: string, message: string }; resolve(['throws', name, code, message]); return }
    request.on('error', ((error: { name: string, code?: string, message: string }) => { resolve(['error', error.name, error.code, error.message]) }) as never)
    request.on('response', ((response: { statusCode: number, resume: () => void }) => { response.resume(); resolve(['response', response.statusCode]) }) as never)
  })
}

/** An `http` module over a stand-in for the browser's dial: every dial is recorded and answers a fake connection that ends at once. */
function shimHttp (): { http: ReturnType<typeof createHttpModule>, dials: string[], DialingAgent: new (options: Record<string, unknown>) => unknown } {
  const dials: string[] = []
  const connect: NetDialFn = async (options) => {
    dials.push(options.host)
    const fake = createFakeTcpSocket({ remoteAddress: options.host, remotePort: options.port })
    fake.push(new TextEncoder().encode('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi'))
    return fake.socket
  }
  /** An agent of the app's own that dials as the module does: a plain one would reach for the page's broker. */
  class DialingAgent extends Agent {
    constructor (options: Record<string, unknown>) { super({ ...options, [kDial]: connect } as never) }
  }
  return { http: createHttpModule({ defaultPort: 80, connect }), dials, DialingAgent }
}

describe('http.request and http.get take the blockList option, as Node does', () => {
  it('refuses a listed address with ERR_IP_BLOCKED on the request, as Node does, and dials nothing', async () => {
    const port = await realLoopback()
    const lists = listsOf('127.0.0.1')
    for (const verb of ['request', 'get'] as const) {
      const node = await outcomeOf(() => verb === 'get'
        ? nodeGet({ host: '127.0.0.1', port, blockList: lists.node, agent: false })
        : nodeRequest({ host: '127.0.0.1', port, blockList: lists.node, agent: false }).end())
      expect(node).toEqual(['error', 'Error', 'ERR_IP_BLOCKED', 'IP(127.0.0.1) is blocked by net.BlockList'])
      const { http, dials } = shimHttp()
      const shim = await outcomeOf(() => verb === 'get'
        ? http.get({ host: '127.0.0.1', port, blockList: lists.shim })
        : http.request({ host: '127.0.0.1', port, blockList: lists.shim }).end())
      expect(shim).toEqual(node)
      expect(dials).toEqual([])
    }
  })

  it('refuses it with the body written first, as a request that was started and sent still ends with the error', async () => {
    const lists = listsOf('127.0.0.1')
    const { http, dials } = shimHttp()
    const request = http.request({ host: '127.0.0.1', port: 8080, method: 'POST', blockList: lists.shim })
    const failures: string[] = []
    request.on('error', (error: { code?: string }) => failures.push(error.code ?? ''))
    request.write('abc')
    request.end('def')
    await vi.waitFor(() => expect(failures).toEqual(['ERR_IP_BLOCKED']))
    expect(dials).toEqual([])
  })

  it('reads the address the request names, from a url string with options too, and leaves every other address alone', async () => {
    const lists = listsOf('127.0.0.1')
    const { http, dials } = shimHttp()
    const url = await outcomeOf(() => http.get('http://127.0.0.1:8080/', { blockList: lists.shim }))
    expect(url).toEqual(['error', 'Error', 'ERR_IP_BLOCKED', 'IP(127.0.0.1) is blocked by net.BlockList'])
    expect(dials).toEqual([])
    expect(await outcomeOf(() => http.get({ host: '127.0.0.2', port: 8080, blockList: lists.shim }))).toEqual(['response', 200])
    expect(await outcomeOf(() => http.get({ host: '127.0.0.1', port: 8080 }))).toEqual(['response', 200])
    expect(dials).toEqual(['127.0.0.2', '127.0.0.1'])
  })

  it('takes the list of the agent, which overrides the request\'s own, as in Node', async () => {
    const port = await realLoopback()
    const lists = listsOf('127.0.0.1')
    const other = listsOf('10.9.9.9')
    const cases: Array<[string, (list: BlockList | NodeBlockList, agent: new (options: Record<string, unknown>) => unknown, own: BlockList | NodeBlockList) => Record<string, unknown>]> = [
      ['an agent that holds the list', (list, make) => ({ agent: new make({ blockList: list }) })],
      ['an agent that holds a list, over the request\'s', (list, make, own) => ({ blockList: own, agent: new make({ blockList: list }) })],
      ['an agent that holds none, under the request\'s', (list, make) => ({ blockList: list, agent: new make({}) })],
      ['an agent that holds the key but no list, over the request\'s', (list, make) => ({ blockList: list, agent: new make({ blockList: undefined }) })]
    ]
    for (const [name, build] of cases) {
      const node = await outcomeOf(() => nodeGet({ host: '127.0.0.1', port, ...build(lists.node, RealAgent as never, other.node) }))
      const { http, DialingAgent } = shimHttp()
      const shim = await outcomeOf(() => http.get({ host: '127.0.0.1', port, ...build(lists.shim, DialingAgent, other.shim) }))
      expect([name, shim]).toEqual([name, node])
    }
  })

  it('throws ERR_INVALID_ARG_TYPE out of the call for a value that is no BlockList, and takes a falsy one for no option', async () => {
    const port = await realLoopback()
    const { http } = shimHttp()
    for (const value of [{}, [], 5, 'x', true, { check: () => true }]) {
      const node = thrownBy(() => nodeGet({ host: '127.0.0.1', port, blockList: value as never, agent: false }))
      expect(node).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', expect.stringContaining('The "options.blockList" property must be an net.BlockList. Received')])
      expect(thrownBy(() => http.get({ host: '127.0.0.1', port, blockList: value }))).toEqual(node)
    }
    for (const value of [undefined, null, false, 0, '']) {
      expect(thrownBy(() => nodeGet({ host: '127.0.0.1', port, blockList: value as never, agent: false }))).toBe('no throw')
      expect(thrownBy(() => http.get({ host: '127.0.0.1', port, blockList: value }))).toBe('no throw')
    }
  })
})

describe('https.request and https.get ignore the blockList option, as Node does', () => {
  it('dials a listed address and does not throw for a value that is no BlockList: the connection is TLS, which takes no list', async () => {
    const dialled: string[] = []
    ;(globalThis as GlobalWithOrivon).orivon = {
      net: {
        connectSecure: async (options: { host: string, port: number }) => { dialled.push(options.host); return createFakeTcpSocket({ remoteAddress: options.host }).socket }
      }
    } as unknown as Orivon
    const list = new BlockList()
    list.addAddress('127.0.0.1')
    const outcomes: unknown[] = []
    for (const blockList of [list, 'x', {}, 5]) {
      const request = shimHttps.get({ host: '127.0.0.1', port: 443, blockList } as never)
      request.on('error', (error: { code?: string }) => outcomes.push(error.code))
      await sleep(10)
      request.destroy()
    }
    expect(dialled).toEqual(['127.0.0.1', '127.0.0.1', '127.0.0.1', '127.0.0.1'])
    expect(outcomes).not.toContain('ERR_IP_BLOCKED')
    expect(outcomes).not.toContain('ERR_INVALID_ARG_TYPE')
  })
})

describe('http.createServer ignores the blockList option, as Node does', () => {
  it('neither validates nor keeps it, and serves a client the list holds', async () => {
    const { shim } = listsOf('127.0.0.1')
    const { server, port } = await startServer((_req, res) => { res.end('served') }, { blockList: shim })
    expect(server.blockList).toBeUndefined()
    expect(Object.hasOwn(server, 'blockList')).toBe(false)
    expect((await fetchFrom(port, '/')).body.toString()).toBe('served')

    // Node's takes none either: it neither keeps a list nor throws for a value that is no list.
    const real = createRealHttpServer({ blockList: listsOf('127.0.0.1').node } as never)
    expect((real as unknown as { blockList?: unknown }).blockList).toBeUndefined()
    expect(thrownBy(() => createRealHttpServer({ blockList: 'x' } as never))).toBe('no throw')
    await expect(startServer(undefined, { blockList: 'x' })).resolves.toBeDefined()
  })
})

describe('https.createServer takes the blockList option as net.createServer does, since Node\'s is a tls.Server', () => {
  const cert = { cert: 'C', key: 'K' }

  async function started (options: Record<string, unknown> = {}): Promise<{ fake: ReturnType<typeof installFakeSecureOrivon>, server: ReturnType<typeof shimHttps.createServer> }> {
    const fake = installFakeSecureOrivon()
    const server = shimHttps.createServer({ ...cert, ...options })
    await new Promise<void>((resolve) => { server.once('listening', resolve); server.listen(8443, '127.0.0.1') })
    await vi.waitFor(() => expect(fake.server.pullCount()).toBe(1))
    return { fake, server }
  }

  it('throws what Node throws for a value that is no BlockList, and takes a falsy one for no option', async () => {
    installFakeSecureOrivon()
    const https = shimHttps
    for (const value of [{}, [], 5, 'x', true, { check: () => true }]) {
      const node = thrownBy(() => createRealHttpsServer({ blockList: value } as never))
      expect(node).toEqual(['TypeError', 'ERR_INVALID_ARG_TYPE', expect.stringContaining('The "options.blockList" property must be an net.BlockList. Received')])
      expect(thrownBy(() => https.createServer({ ...cert, blockList: value }))).toEqual(node)
    }
    for (const value of [undefined, null, false, 0, '']) {
      expect(thrownBy(() => https.createServer({ ...cert, blockList: value }))).toBe('no throw')
      expect(Object.hasOwn(https.createServer({ ...cert, blockList: value }), 'blockList')).toBe(false)
    }
  })

  it('keeps the list as the property blockList of the server', () => {
    installFakeSecureOrivon()
    const { shim, node } = listsOf('10.1.2.3')
    expect(shimHttps.createServer({ ...cert, blockList: shim }).blockList).toBe(shim)
    expect((createRealHttpsServer({ blockList: node } as never) as unknown as { blockList?: unknown }).blockList).toBe(node)
  })

  it('closes a connection from an address the list holds with no connection and no request, and serves the others', async () => {
    const list = new BlockList()
    list.addSubnet('10.1.0.0', 16)
    const { fake, server } = await started({ blockList: list })
    const events: string[] = []
    server.on('connection', () => events.push('connection'))
    server.on('secureConnection', () => events.push('secureConnection'))
    server.on('request', () => events.push('request'))
    server.on('drop', () => events.push('drop'))

    const blocked = fake.deliver({}, { remoteAddress: '10.1.2.3' })
    await sleep(10)
    blocked.push(new TextEncoder().encode('GET / HTTP/1.1\r\nHost: a\r\n\r\n'))
    await sleep(10)
    expect(events).toEqual([])
    expect(blocked.closed()).toBe(true)
    expect(blocked.written).toEqual([])

    const allowed = fake.deliver({}, { remoteAddress: '10.2.2.3' })
    await sleep(10)
    allowed.push(new TextEncoder().encode('GET / HTTP/1.1\r\nHost: a\r\n\r\n'))
    await vi.waitFor(() => expect(events).toContain('request'))
    expect(events).toEqual(['connection', 'secureConnection', 'request'])
    expect(allowed.closed()).toBe(false)
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  it('serves every client when no list was given', async () => {
    const { fake, server } = await started()
    const events: string[] = []
    server.on('connection', () => events.push('connection'))
    fake.deliver({}, { remoteAddress: '10.1.2.3' })
    await vi.waitFor(() => expect(events).toEqual(['connection']))
    server.closeAllConnections()
    server.close()
  })
})
