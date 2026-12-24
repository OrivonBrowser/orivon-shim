// What an https server has beside `http`'s own life: its limits, its events and how it closes, the same scenario run
// against Node's `http` and `https` and against the shim's, over loopback with real sockets. Beside them, a plain
// `net.Socket` nobody listens to for data.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nodeHttp from 'node:http'
import * as nodeHttps from 'node:https'
import * as nodeNet from 'node:net'
import * as nodeTls from 'node:tls'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import * as certs from '../../tls-engine/tests/fixtures/certs.js'

type Https = typeof nodeHttps
type Net = typeof nodeNet

let shimHttps: Https
let shimNet: Net
const closers: Array<() => void> = []

beforeEach(async () => {
  vi.resetModules()
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } } as unknown as Orivon
  shimHttps = await import('../https.js') as unknown as Https
  shimNet = await import('../../net/net.js') as unknown as Net
})

afterEach(() => {
  for (const close of closers.splice(0)) close()
  delete (globalThis as { orivon?: unknown }).orivon
})

const PAIR = { key: certs.SERVER_KEY, cert: certs.SERVER_CERT }
const pause = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

async function listen (server: nodeNet.Server): Promise<number> {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  closers.push(() => { (server as nodeHttp.Server).closeAllConnections?.(); server.close() })
  return (server.address() as nodeNet.AddressInfo).port
}

/** A TLS client from Node that sends `request` and gathers what the server answers until the connection ends. */
function talk (port: number, request: string): { seen: () => string, ended: Promise<string>, socket: nodeTls.TLSSocket } {
  let seen = ''
  const socket = nodeTls.connect({ port, host: '127.0.0.1', ca: certs.CA }, () => { socket.write(request) })
  socket.on('data', (chunk) => { seen += String(chunk) })
  socket.on('error', () => {})
  closers.push(() => { socket.destroy() })
  return { seen: () => seen, ended: new Promise((resolve) => { socket.on('close', () => { resolve(seen) }) }), socket }
}

const status = (answer: string): string => answer.split('\r\n')[0]!

async function both<T> (scenario: (https: Https) => Promise<T>): Promise<[T, T]> {
  return [await scenario(nodeHttps), await scenario(shimHttps)]
}

describe('an https server beside Node\'s', () => {
  it('leaves the headers past maxHeadersCount out of the request', async () => {
    const [node, ours] = await both(async (https) => {
      const seen: unknown[] = []
      for (const max of [2, 0, null]) {
        const server = https.createServer(PAIR, (req, res) => { seen.push([req.headers, req.rawHeaders.length, (req as any).headersDistinct]); res.end() })
        server.maxHeadersCount = max
        const port = await listen(server)
        await talk(port, 'GET / HTTP/1.1\r\nHost: a\r\nX-A: 1\r\nX-B: 2\r\nConnection: close\r\n\r\n').ended
      }
      return seen
    })
    expect(ours).toEqual(node)
  })

  it('closes its idle connections and lets a request finish on close()', async () => {
    const [node, ours] = await both(async (https) => {
      let release = (): void => {}
      let held = (): void => {}
      const slow = new Promise<void>((resolve) => { held = resolve })
      const server = https.createServer(PAIR, (req, res) => {
        if (req.url === '/slow') { release = () => { res.end('slow') }; held() } else res.end('quick')
      })
      const port = await listen(server)
      const idle = talk(port, 'GET / HTTP/1.1\r\nHost: a\r\n\r\n')
      const busy = talk(port, 'GET /slow HTTP/1.1\r\nHost: a\r\n\r\n')
      // Both requests are the server's once the one is answered and the other is held.
      await Promise.all([slow, expect.poll(idle.seen, { timeout: 30_000 }).toContain('quick')])
      let closed = false
      server.close(() => { closed = true })
      const first = status(await idle.ended)
      const before = closed
      release()
      const second = await busy.ended
      await pause(100)
      return [first, before, status(second), second.includes('slow'), closed]
    })
    expect(ours).toEqual(node)
  })

  it('closes every connection with closeAllConnections and with Symbol.asyncDispose', async () => {
    const [node, ours] = await both(async (https) => {
      const server = https.createServer(PAIR, () => {})
      const port = await listen(server)
      // Closed once the server has the request: a connection still in its handshake is not one of its connections yet.
      const asked = new Promise<void>((resolve) => { server.once('request', () => { resolve() }) })
      const open = talk(port, 'GET / HTTP/1.1\r\nHost: a\r\n\r\n')
      await asked
      server.closeAllConnections()
      await open.ended
      const listening = server.listening
      await (server as any)[Symbol.asyncDispose]()
      let again: unknown = 'ok'
      try { await (server as any)[Symbol.asyncDispose]() } catch (error) { again = (error as NodeJS.ErrnoException).code }
      return [listening, server.listening, again, open.seen()]
    })
    expect(ours).toEqual(node)
  })

  it('leaves a connection still before its handshake open over closeAllConnections', async () => {
    const [node, ours] = await both(async (https) => {
      const server = https.createServer(PAIR, () => {})
      const port = await listen(server)
      const taken = new Promise<nodeNet.Socket>((resolve) => { server.once('connection', resolve) })
      const client = nodeNet.connect(port, '127.0.0.1')
      client.on('error', () => {})
      closers.push(() => { client.destroy() })
      const accepted = await taken
      closers.push(() => { accepted.destroy() })
      server.closeAllConnections()
      return [accepted.destroyed, client.destroyed]
    })
    expect(ours).toEqual(node)
    expect(ours).toEqual([false, false])
  })

  it('asks checkContinue, answers Expect by itself, and hands an upgrade over', async () => {
    const [node, ours] = await both(async (https) => {
      const expecting = 'POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 2\r\nExpect: 100-continue\r\nConnection: close\r\n\r\nhi'
      const plain = https.createServer(PAIR, (req, res) => { req.resume(); req.on('end', () => { res.end() }) })
      const first = await talk(await listen(plain), expecting).ended
      const asked = https.createServer(PAIR, () => {})
      asked.on('checkContinue', (req, res) => { res.writeHead(417); res.end() })
      const second = await talk(await listen(asked), expecting).ended
      asked.on('upgrade', (req, socket, head) => { socket.end(`HTTP/1.1 101 Switching Protocols\r\n\r\n${req.url} ${String(head)} ${(socket as nodeTls.TLSSocket).encrypted}`) })
      const third = await talk((asked.address() as nodeNet.AddressInfo).port, 'GET /up HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\nearly').ended
      return [status(first), status(second), third]
    })
    expect(ours).toEqual(node)
  })

  it('has Node\'s limits and timeouts and applies them', async () => {
    const [node, ours] = await both(async (https) => {
      const server = https.createServer(PAIR, () => {}) as any
      const defaults = [server.timeout, server.keepAliveTimeout, server.headersTimeout, server.requestTimeout, server.maxHeadersCount]
      server.headersTimeout = 200
      server.connectionsCheckingInterval = 50
      const port = await listen(server)
      let timed = 0
      server.setTimeout(150, (socket: nodeNet.Socket) => { timed++; socket.destroy() })
      await talk(port, 'GET / HTTP/1.1\r\n').ended
      return [defaults, timed]
    })
    expect(ours).toEqual(node)
  })
})

describe('a net.Socket with no data listener, beside Node\'s', () => {
  // Node's own mark is 64 KiB on Windows and 16 KiB elsewhere.
  it.skipIf(process.platform === 'win32')('reads ahead no further than its high water mark, and hears the end of a short answer', async () => {
    const run = async (net: Net): Promise<unknown> => {
      const results: unknown[] = []
      for (const size of [10, 4 * 1024 * 1024]) {
        const server = nodeNet.createServer((socket) => { socket.on('error', () => {}); socket.end(Buffer.alloc(size)) })
        const port = await listen(server)
        const socket = net.connect({ port, host: '127.0.0.1' })
        socket.on('error', () => {})
        closers.push(() => { socket.destroy() })
        let ended = false
        socket.on('end', () => { ended = true })
        await pause(400)
        results.push([size, ended, socket.readableLength <= size, socket.readableLength < 1024 * 1024, socket.readableHighWaterMark, socket.readableFlowing])
      }
      return results
    }
    expect(await run(shimNet)).toEqual(await run(nodeNet))
  })
})
