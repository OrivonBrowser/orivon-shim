// What a request asks of its agent, and what it reads back: an agent that overrides `createConnection`, as the
// proxy-agent packages do, routes the request; an agent that says `keepAlive` pools its socket; and the trailers of a
// chunked response arrive. Each case reads the package's client over a fake socket and Node's own client over a real one
// that sends the same bytes.

import nodeHttp from 'node:http'
import { createServer as createRawServer, type Server as RawServer } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeTcpSocket, type FakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Dial = { host: string, port: number }

const enc = new TextEncoder()
const dec = new TextDecoder()

const CHUNKED_WITH_TRAILER = 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nTrailer: X-Checksum\r\nConnection: close\r\n\r\n5\r\nhello\r\n0\r\nX-Checksum: abc123\r\n\r\n'

/** A page whose broker dials the sockets `next` hands out, one per call, and records where each dial went. */
function installPage (next: () => FakeTcpSocket): { plain: Dial[], secure: Dial[] } {
  const plain: Dial[] = []
  const secure: Dial[] = []
  ;(globalThis as GlobalWithOrivon).orivon = {
    net: {
      connect: async (opts: Dial) => { plain.push({ host: opts.host, port: opts.port }); return next().socket },
      connectSecure: async (opts: Dial) => { secure.push({ host: opts.host, port: opts.port }); return next().socket }
    }
  } as unknown as Orivon
  return { plain, secure }
}

const raw: RawServer[] = []
afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  for (const server of raw.splice(0)) await new Promise<void>((resolve) => { server.close(() => resolve()) })
})

/** A TCP server that answers each request with `reply`, closing the connection after it unless `keepOpen`, and counts the connections it accepted. */
async function rawServer (reply: string, keepOpen = false): Promise<{ port: number, connections: () => number }> {
  let accepted = 0
  const server = createRawServer((socket) => {
    accepted += 1
    socket.on('error', () => {})
    socket.on('data', () => { if (keepOpen) socket.write(reply); else socket.end(reply) })
  })
  raw.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as { port: number }).port, connections: () => accepted }
}

/** What a request to a fake page ends with: its response, read to the end. */
async function readResponse (sent: unknown): Promise<{ body: string, trailers: unknown, rawTrailers: unknown }> {
  const request = sent as NodeJS.EventEmitter
  return await new Promise((resolve, reject) => {
    request.on('error', reject)
    request.on('response', (response: NodeJS.ReadableStream & { trailers: unknown, rawTrailers: unknown }) => {
      const parts: Buffer[] = []
      response.on('data', (chunk: Buffer) => parts.push(Buffer.from(chunk)))
      response.on('end', () => { resolve({ body: Buffer.concat(parts).toString(), trailers: response.trailers, rawTrailers: response.rawTrailers }) })
    })
  })
}

/** The module a build gives for `http` or `https`: the two have one shape. */
async function loadModule (file: 'http.js' | 'https.js'): Promise<typeof import('../http.js')> {
  return file === 'http.js' ? await import('../http.js') : await import('../https.js') as unknown as typeof import('../http.js')
}

describe.each([['http', 'http.js', 'plain'], ['https', 'https.js', 'secure']] as const)('the %s client', (scheme, file, route) => {
  const fresh = (): FakeTcpSocket => {
    const fake = createFakeTcpSocket()
    queueMicrotask(() => { fake.push(enc.encode(CHUNKED_WITH_TRAILER)); fake.end() })
    return fake
  }

  it('asks a proxy agent for the connection, so the request goes to the proxy', async () => {
    const dials = installPage(fresh)
    const module = await loadModule(file)
    let asked = 0
    class ProxyAgent extends module.Agent {
      override createConnection (options: never, callback?: never): never {
        asked += 1
        return (module.Agent.prototype as unknown as { createConnection: (o: object, c?: unknown) => never }).createConnection.call(this, { ...(options as object), host: 'proxy.example', port: 3128 }, callback)
      }
    }
    const result = await readResponse(module.get({ host: 'target.example', port: scheme === 'http' ? 80 : 443, path: '/', agent: new ProxyAgent() }))
    expect(result.body).toBe('hello')
    expect(asked).toBe(1)
    expect(dials[route]).toEqual([{ host: 'proxy.example', port: 3128 }])
  })

  it('pools a keepAlive agent\'s socket, so two requests share one connection', async () => {
    const reply = enc.encode('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok')
    const sockets: FakeTcpSocket[] = []
    const dials = installPage(() => { const fake = createFakeTcpSocket(); sockets.push(fake); return fake })
    const module = await loadModule(file)
    const agent = new module.Agent({ keepAlive: true, maxSockets: 1 })
    for (let turn = 1; turn <= 2; turn++) {
      const request = module.get({ host: 'a.example', path: '/', agent })
      const read = readResponse(request)
      await vi.waitFor(() => expect(sockets[0]?.written.length).toBe(turn))
      sockets[0]?.push(reply)
      expect((await read).body).toBe('ok')
    }
    expect(dials[route]).toHaveLength(1)
    expect(sockets[0]?.written.map((chunk) => dec.decode(chunk)).join('')).toContain('Connection: keep-alive\r\n')
    agent.destroy()
  })

  it('reads the trailers of a chunked response', async () => {
    installPage(fresh)
    const module = await loadModule(file)
    const result = await readResponse(module.get({ host: 'a.example', path: '/' }))
    expect(result).toEqual({ body: 'hello', trailers: { 'x-checksum': 'abc123' }, rawTrailers: ['X-Checksum', 'abc123'] })
  })
})

describe('Node\'s own http client, on the same bytes', () => {
  it('asks the agent for the connection, so a proxy agent routes the request', async () => {
    const server = await rawServer(CHUNKED_WITH_TRAILER)
    let asked = 0
    class ProxyAgent extends nodeHttp.Agent {
      override createConnection (options: never, callback?: never): ReturnType<nodeHttp.Agent['createConnection']> { asked += 1; return super.createConnection(options, callback) }
    }
    const result = await readResponse(nodeHttp.get({ host: '127.0.0.1', port: server.port, path: '/', agent: new ProxyAgent() }))
    expect(result.body).toBe('hello')
    expect(asked).toBe(1)
  })

  it('reads the trailers of the chunked response', async () => {
    const server = await rawServer(CHUNKED_WITH_TRAILER)
    const result = await readResponse(nodeHttp.get({ host: '127.0.0.1', port: server.port, path: '/' }))
    expect(result.trailers).toEqual({ 'x-checksum': 'abc123' })
    expect(result.rawTrailers).toEqual(['X-Checksum', 'abc123'])
  })

  it('pools a keepAlive agent\'s socket, so two requests share one connection', async () => {
    const server = await rawServer('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok', true)
    const agent = new nodeHttp.Agent({ keepAlive: true, maxSockets: 1 })
    try {
      await readResponse(nodeHttp.get({ host: '127.0.0.1', port: server.port, path: '/', agent }))
      await readResponse(nodeHttp.get({ host: '127.0.0.1', port: server.port, path: '/', agent }))
      expect(server.connections()).toBe(1)
    } finally {
      agent.destroy()
    }
  })
})
