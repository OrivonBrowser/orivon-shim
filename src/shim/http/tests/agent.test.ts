// http.Agent and ClientRequest beside Node's: each case runs once with `node:http` and once with the shim's `http`,
// against the same real server, and the two traces must be equal. The shim's connections are real sockets, handed to it
// as orivon.net.connect (../../tests/support/real-tcp-connect.ts).

import { checkServerIdentity } from '../../net/tls-identity.js'
import nodeHttp from 'node:http'
import nodeHttps from 'node:https'
import { createServer as createRawServer, type AddressInfo, type Server as RawServer } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import http from '../http.js'
import https from '../https.js'
import { BlockList } from '../../net/block-list.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { AsyncLocalStorage as NodeStorage } from 'node:async_hooks'
import { AsyncLocalStorage as ShimStorage } from '../../polyfills/async-hooks.js'

type Http = typeof nodeHttp
const shimHttp = http as unknown as Http
const shimHttps = https as unknown as typeof nodeHttps

const servers: Array<nodeHttp.Server | RawServer> = []
let previous: unknown

beforeEach(() => {
  previous = (globalThis as { orivon?: unknown }).orivon
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket() } }
})

afterEach(() => {
  shimHttp.globalAgent.destroy()
  nodeHttp.globalAgent.destroy()
  for (const server of servers.splice(0)) {
    ;(server as { closeAllConnections?: () => void }).closeAllConnections?.()
    server.close()
  }
  ;(globalThis as { orivon?: unknown }).orivon = previous
})

async function serve (handler: nodeHttp.RequestListener): Promise<number> {
  const server = nodeHttp.createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

async function raw (answer: string): Promise<number> {
  const server = createRawServer((socket) => { socket.once('data', () => socket.end(answer)); socket.on('error', () => {}) })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

const read = async (res: nodeHttp.IncomingMessage): Promise<string> => {
  let text = ''
  res.setEncoding('utf8')
  for await (const chunk of res) text += chunk as string
  return text
}

const closed = async (req: nodeHttp.ClientRequest): Promise<void> => { await new Promise<void>((resolve) => req.once('close', () => resolve())) }
const tick = async (ms = 20): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** Runs `run` with both modules and returns [shim's, Node's]. */
async function both<T> (run: (module: Http) => Promise<T>): Promise<[T, T]> {
  return [await run(shimHttp), await run(nodeHttp)]
}

const same = async <T>(run: (module: Http) => Promise<T>, expected?: T): Promise<void> => {
  const [shim, node] = await both(run)
  expect(shim).toEqual(node)
  if (expected !== undefined) expect(node).toEqual(expected)
}

describe('the global agent keeps connections alive, as Node 24\'s does', () => {
  it('reuses one connection for requests that follow each other, and says so on the request', async () => {
    const port = await serve((req, res) => { res.end(String(req.socket.remotePort)) })
    await same(async (module) => {
      const ports: string[] = []
      const reused: boolean[] = []
      for (let i = 0; i < 3; i++) {
        const req = module.get({ host: '127.0.0.1', port })
        const res = await new Promise<nodeHttp.IncomingMessage>((resolve) => req.once('response', resolve))
        ports.push(await read(res))
        reused.push(req.reusedSocket)
        await tick()
      }
      return { connections: new Set(ports).size, reused, free: Object.values(module.globalAgent.freeSockets).map((s) => s?.length) }
    }, { connections: 1, reused: [false, true, true], free: [1] })
  })

  it('sends Connection: keep-alive with no Content-Length for a bodyless GET', async () => {
    const port = await serve((req, res) => { res.end(JSON.stringify(req.rawHeaders.filter((_, i) => i % 2 === 0))) })
    await same(async (module) => await new Promise<string>((resolve) => { module.get({ host: '127.0.0.1', port }, (res) => { void read(res).then(resolve) }) }),
      JSON.stringify(['Host', 'Connection']))
  })

  it('closes a connection the server ends with Connection: close, and pools nothing', async () => {
    const port = await serve((_req, res) => { res.setHeader('Connection', 'close'); res.end('x') })
    await same(async (module) => {
      const req = module.get({ host: '127.0.0.1', port })
      const res = await new Promise<nodeHttp.IncomingMessage>((resolve) => req.once('response', resolve))
      await read(res)
      await closed(req)
      await tick()
      return { free: Object.keys(module.globalAgent.freeSockets).length, sockets: Object.keys(module.globalAgent.sockets).length }
    }, { free: 0, sockets: 0 })
  })
})

describe('the pool limits', () => {
  it('queues requests past maxSockets and serves them over the same connection', async () => {
    const port = await serve((req, res) => { setTimeout(() => res.end(String(req.socket.remotePort)), 10) })
    await same(async (module) => {
      const agent = new module.Agent({ keepAlive: true, maxSockets: 1 })
      const bodies = [0, 1, 2].map(async () => await new Promise<string>((resolve) => { module.get({ host: '127.0.0.1', port, agent }, (res) => { void read(res).then(resolve) }) }))
      const waiting = Object.values(agent.requests).map((q) => q?.length)
      const ports = await Promise.all(bodies)
      await tick()
      agent.destroy()
      return { waiting, connections: new Set(ports).size }
    }, { waiting: [2], connections: 1 })
  })

  it('names a pool as Node does', async () => {
    const cases = [{}, { host: 'a', port: 1 }, { host: 'a', port: 1, localAddress: 'l', family: 6 }, { socketPath: '/s' }]
    for (const options of cases) expect(new shimHttp.Agent().getName(options)).toBe(new nodeHttp.Agent().getName(options))
    const tls = [{ host: 'a', port: 443, rejectUnauthorized: false, ca: 'c', sigalgs: 's', servername: 'b' }, {}, { secureOptions: 0, honorCipherOrder: false }]
    for (const options of tls) expect(new shimHttps.Agent().getName(options)).toBe(new nodeHttps.Agent().getName(options))
  })

  it('is callable without new and through util.inherits-style application', async () => {
    const Agent = shimHttp.Agent as unknown as (this: unknown, options?: object) => nodeHttp.Agent
    expect(Agent.call(undefined)).toBeInstanceOf(shimHttp.Agent)
    class Mine extends (shimHttp.Agent as unknown as new () => nodeHttp.Agent) {}
    expect(new Mine().getName({ host: 'h' })).toBe('h::')
  })
})

describe('a proxy agent is used, never bypassed', () => {
  it('asks the agent\'s createConnection for the connection, as Node does', async () => {
    const port = await serve((_req, res) => { res.end('via agent') })
    await same(async (module) => {
      const calls: string[] = []
      class Proxying extends (module.Agent as unknown as new () => nodeHttp.Agent) {
        override createConnection (options: { host?: string, port?: number }, callback?: unknown): never {
          calls.push(`${String(options.host)}`)
          return (module.Agent.prototype as unknown as { createConnection: (o: object, c?: unknown) => never }).createConnection.call(this, { ...options, host: '127.0.0.1', port }, callback)
        }
      }
      const body = await new Promise<string>((resolve) => { (module as unknown as typeof nodeHttp).get({ host: 'example.invalid', port: 80, agent: new Proxying() }, (res) => { void read(res).then(resolve) }) })
      return { calls, body }
    }, { calls: ['example.invalid'], body: 'via agent' })
  })

  it('asks an addRequest override for the socket, so an agent-base style agent decides', async () => {
    const port = await serve((_req, res) => { res.end('ok') })
    await same(async (module) => {
      let asked = 0
      const agent = new module.Agent()
      const add = (agent as unknown as { addRequest: (req: nodeHttp.ClientRequest, options: object) => void }).addRequest.bind(agent)
      ;(agent as unknown as { addRequest: (req: nodeHttp.ClientRequest, options: object) => void }).addRequest = (req, options) => { asked++; add(req, options) }
      await new Promise<void>((resolve) => { module.get({ host: '127.0.0.1', port, agent }, (res) => { res.resume(); res.on('end', resolve) }) })
      return asked
    }, 1)
  })

  it('reports an error a proxy agent hands back on the request, never dialling the host itself', async () => {
    await same(async (module) => {
      const agent = new module.Agent()
      ;(agent as unknown as { createSocket: (req: unknown, o: unknown, cb: (e: Error) => void) => void }).createSocket = (_req, _o, cb) => { cb(new Error('proxy refused')) }
      return await new Promise<string>((resolve) => { module.get({ host: 'example.invalid', agent }).on('error', (error) => resolve(error.message)) })
    }, 'proxy refused')
  })

  it('writes the request to an HTTP proxy named by proxyEnv in absolute form, as Node does', async () => {
    const seen: string[] = []
    const port = await serve((req, res) => { seen.push(`${String(req.url)} ${String(req.headers['proxy-authorization'])}`); res.end('p') })
    await same(async (module) => {
      const agent = new module.Agent({ proxyEnv: { HTTP_PROXY: `http://user:pw@127.0.0.1:${port}` } } as unknown as nodeHttp.AgentOptions)
      await new Promise<void>((resolve) => { module.get({ host: 'example.invalid', path: '/a?b=1', agent }, (res) => { res.resume(); res.on('end', resolve) }) })
      agent.destroy()
      return seen.splice(0)
    }, ['http://example.invalid/a?b=1 Basic dXNlcjpwdw=='])
  })

  it('fails an https request whose proxy refuses the connection, and never sends it straight out', async () => {
    const agent = new shimHttps.Agent({ proxyEnv: { HTTPS_PROXY: 'http://127.0.0.1:1' } } as unknown as nodeHttps.AgentOptions)
    const error = await new Promise<NodeJS.ErrnoException>((resolve) => { shimHttps.get({ host: 'example.invalid', agent }).on('error', resolve) })
    expect(error.code).toBe('ECONNREFUSED')
  })
})

describe('what a response carries', () => {
  it('delivers the trailers of a chunked response', async () => {
    const port = await serve((_req, res) => { res.setHeader('Trailer', 'X-Sum'); res.write('a'); res.addTrailers({ 'X-Sum': '7' }); res.end() })
    await same(async (module) => await new Promise<unknown>((resolve) => {
      module.get({ host: '127.0.0.1', port }, (res) => { res.resume(); res.on('end', () => resolve([res.trailers, res.rawTrailers])) })
    }), [{ 'x-sum': '7' }, ['X-Sum', '7']])
  })

  it('reports a malformed answer with Node\'s code and message', async () => {
    const port = await raw('bad http = should trigger parse error')
    await same(async (module) => await new Promise<unknown>((resolve) => {
      module.get({ host: '127.0.0.1', port }).on('error', (error: Error & { code?: string }) => resolve([error.code, error.message]))
    }), ['HPE_INVALID_CONSTANT', 'Parse Error: Expected HTTP/, RTSP/ or ICE/'])
  })

  it('combines repeated headers as Node does', async () => {
    const port = await raw('HTTP/1.1 200 OK\r\nContent-Type: a\r\nContent-Type: b\r\nSet-Cookie: c\r\nSet-Cookie: d\r\nX-A: 1\r\nX-A: 2\r\nContent-Length: 0\r\n\r\n')
    await same(async (module) => await new Promise<unknown>((resolve) => { module.get({ host: '127.0.0.1', port }, (res) => { res.resume(); resolve(res.headers) }) }))
  })

  it('orders the events of an exchange as Node does', async () => {
    const port = await serve((_req, res) => { res.end('body') })
    await same(async (module) => {
      const events: string[] = []
      const req = module.request({ host: '127.0.0.1', port, method: 'POST', agent: new module.Agent() })
      for (const name of ['socket', 'finish', 'response', 'close', 'error', 'abort']) req.on(name, () => events.push(name))
      req.on('response', (res) => { res.on('end', () => events.push('end')); res.resume() })
      req.end('x')
      await closed(req)
      return events
    })
  })

  it('emits an error and close for a request destroyed before its socket, as Node does', async () => {
    const port = await serve((_req, res) => { res.end() })
    await same(async (module) => {
      const events: string[] = []
      const req = module.get({ host: '127.0.0.1', port })
      req.on('error', (error: Error & { code?: string }) => events.push(`error ${String(error.code)}`))
      req.on('abort', () => events.push('abort'))
      req.abort()
      await closed(req)
      return [events, req.aborted, req.destroyed]
    })
  })
})

describe('a pooled socket runs each response in its request\'s context, not in the one that opened it', () => {
  it('gives the store of each request to its socket, response, data, end and close events, as Node does', async () => {
    const port = await serve((_req, res) => { res.end('ok') })
    await same(async (module) => {
      const storage = (module === nodeHttp ? new NodeStorage<string>() : new ShimStorage()) as NodeStorage<string>
      const agent = new module.Agent({ keepAlive: true, maxSockets: 1 })
      const seen: string[] = []
      const ask = async (name: string): Promise<void> => {
        await new Promise<void>((resolve) => {
          storage.run(name, () => {
            const note = (event: string): void => { seen.push(`${name} ${event} ${String(storage.getStore())}`) }
            const request = module.get({ host: '127.0.0.1', port, agent }, (res) => {
              note('response')
              res.on('data', () => note('data'))
              res.on('end', () => note('end'))
            })
            request.on('socket', () => note('socket'))
            request.on('close', () => { note('close'); resolve() })
          })
        })
      }
      await ask('first')
      await ask('second')
      agent.destroy()
      return seen
    })
  })
})

describe('https over a socketPath', () => {
  it('dials the local socket, ENOENT where nothing listens there, and never the host instead', async () => {
    const dialed: unknown[] = []
    ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: async (opts: unknown) => { dialed.push(opts); throw new Error('dialed') }, connectSecure: async (opts: unknown) => { dialed.push(opts); throw new Error('dialed') } } }
    const error = await new Promise<NodeJS.ErrnoException>((resolve) => { shimHttps.get({ host: 'example.com', socketPath: '/s', path: '/' }).on('error', resolve) })
    expect(error.code).toBe('ENOENT')
    expect(dialed).toEqual([])
  })
})

describe('a pooled socket destroyed while it waits', () => {
  it('is never handed out again, wherever it sits in the pool', () => {
    for (const scheduling of ['lifo', 'fifo'] as const) {
      const agent = new (http.Agent as unknown as new (options: object) => any)({ keepAlive: true, scheduling })
      const name = agent.getName({ host: 'h', port: 80 })
      const good = { destroyed: false }
      const dead = { destroyed: true }
      agent.freeSockets[name] = scheduling === 'lifo' ? [good, dead] : [dead, good]
      const handed: unknown[] = []
      agent.reuseSocket = (socket: unknown) => { handed.push(socket) }
      agent.addRequest({ getHeader: () => undefined, onSocket: () => {}, timeout: undefined }, { host: 'h', port: 80 })
      expect(handed).toEqual([good])
      expect(agent.freeSockets[name]).toBeUndefined()
    }
  })
})

describe('the array form of headers', () => {
  it('is refused at an odd length with Node\'s code and message', async () => {
    await same(async (module) => {
      try {
        module.request({ host: '127.0.0.1', port: 1, headers: ['a', '1', 'b'] }).destroy()
        return 'sent'
      } catch (error) {
        return [(error as NodeJS.ErrnoException).code, (error as Error).message]
      }
    }, ['ERR_INVALID_ARG_VALUE', "The argument 'headers' is invalid. Received [ 'a', '1', 'b' ]"])
  })
})

describe('a server that answers one request twice', () => {
  it('gives the first response whole, with its end, and closes the connection', async () => {
    const whole = 'HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello'
    const port = await raw(whole + whole)
    await same(async (module) => {
      const req = module.get({ host: '127.0.0.1', port })
      const res = await new Promise<nodeHttp.IncomingMessage>((resolve, reject) => { req.once('response', resolve).once('error', reject) })
      return [await read(res), res.complete]
    }, ['hello', true])
  })
})

describe('a request with a blockList and a kept-alive connection', () => {
  it('is not handed a connection to a listed address, whether it was free or the request was waiting for it', async () => {
    const port = await serve((_req, res) => { setTimeout(() => { res.end('ok') }, 10) })
    const list = new BlockList()
    list.addAddress('127.0.0.1')
    for (const maxSockets of [Infinity, 1]) {
      const agent = new shimHttp.Agent({ keepAlive: true, maxSockets })
      const outcome = (options: object): Promise<string> => new Promise((resolve) => {
        shimHttp.get({ host: '127.0.0.1', port, agent, ...options }, (res) => { void read(res).then(resolve) }).on('error', (error: NodeJS.ErrnoException) => { resolve(error.code ?? '') })
      })
      const first = outcome({})
      if (maxSockets === 1) expect(await Promise.all([first, outcome({ blockList: list })])).toEqual(['ok', 'ERR_IP_BLOCKED'])
      else {
        expect(await first).toBe('ok')
        await tick()
        expect(await outcome({ blockList: list })).toBe('ERR_IP_BLOCKED')
        expect(await outcome({ blockList: new BlockList() })).toBe('ok')
      }
      agent.destroy()
    }
  })
})

describe('a request through an HTTP proxy named by proxyEnv', () => {
  it('asks the proxy for the host it was given, whatever the path begins with, however the headers were given', async () => {
    const seen: string[] = []
    const proxy = await serve((req, res) => { seen.push(req.url ?? ''); res.end() })
    const agent = new shimHttp.Agent({ proxyEnv: { HTTP_PROXY: `http://127.0.0.1:${proxy}` } } as never)
    for (const extra of [{ path: '/a' }, { path: '//other.test/x' }, { path: 'http://other.test/x' }, { path: '/b', headers: ['host', 'api.test'] }, { path: '/c', headers: { host: 'named.test' } }]) {
      await new Promise<void>((resolve, reject) => {
        shimHttp.get({ host: 'api.test', agent, ...extra } as never, (res) => { void read(res).then(() => { resolve() }) }).on('error', reject)
      })
    }
    expect(seen).toEqual(['http://api.test/a', 'http://api.test//other.test/x', 'http://api.test/http://other.test/x', 'http://api.test/b', 'http://named.test/c'])
    agent.destroy()
  })
})

describe('an https agent\'s name for a client certificate', () => {
  it('tells apart two given as objects, by their bytes and passphrase', () => {
    const agent = new shimHttps.Agent()
    const name = (options: object): string => agent.getName({ host: 'api.test', port: 443, ...options } as never)
    for (const field of ['pfx', 'key']) {
      const bytes = field === 'pfx' ? 'buf' : 'pem'
      const of = (content: string, passphrase?: string): string => name({ [field]: [{ [bytes]: Buffer.from(content), passphrase }] })
      expect(of('one')).toBe(of('one'))
      expect(new Set([of('one'), of('two'), of('one', 'p'), name({ [field]: { [bytes]: 'three' } })]).size).toBe(4)
    }
    expect(name({ pfx: Buffer.from('plain') })).toContain('plain')
  })
})

describe('an https agent\'s name for what the app checks a server with', () => {
  const agent = new shimHttps.Agent()
  const name = (options: object): string => agent.getName({ host: 'api.test', port: 443, ...options } as never)

  it.each(['checkServerIdentity', 'secureContext'])('tells two values of %s apart, and keeps one value on one name', (field) => {
    const make = (): object => field === 'secureContext' ? { context: {} } : () => undefined
    const [one, two] = [make(), make()]
    expect(name({ [field]: one })).toBe(name({ [field]: one }))
    expect(new Set([name({}), name({ [field]: one }), name({ [field]: two })]).size).toBe(3)
  })

  it('leaves the name as Node writes it when the check is Node\'s own', () => {
    expect(name({ checkServerIdentity })).toBe(name({}))
  })
})
