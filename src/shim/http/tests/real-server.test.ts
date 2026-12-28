// Everything else in this directory fakes orivon.net.connect/connectSecure
// with an in-memory duplex. This file is the one exception, and it exists
// for a specific reason named in the queue item's own instructions: prove
// the wire framing (status line, headers, chunked decode, a real request
// body) against BYTES A REAL HTTP IMPLEMENTATION PRODUCED, not against this
// file's own idea of what HTTP looks like.
//
// It does not touch orivon.* or need a broker: `connectViaRealSocket` opens
// a real `node:net` socket to a real `node:http` server on loopback and
// bridges it through `Duplex.toWeb` into the exact TcpSocket shape
// (handles.ts) http/client.ts consumes -- the same bridge shape a real
// preload's ports/socket.ts wraps a real OS socket in, just built directly
// against Node here instead of through the broker/IPC layers this lane does
// not own. This is the strongest verification available without the
// Electron launch this lane was not given.

import { createServer, type IncomingMessage as NodeServerRequest, type ServerResponse } from 'node:http'
import { connect as netConnect } from 'node:net'
import { Duplex } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { createHttpModule, type ConnectFn } from '../client.js'
import type { IncomingMessage } from '../message.js'
import type { TcpSocket } from '../../../contracts/handles.js'

async function withServer (handler: (req: NodeServerRequest, res: ServerResponse) => void): Promise<{ port: number, close: () => Promise<void> }> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a real TCP address from listen(0)')
  return {
    port: address.port,
    close: async () => new Promise<void>((resolve, reject) => server.close((err) => (err !== undefined ? reject(err) : resolve())))
  }
}

/** Bridges a real node:net socket into the plaintext TcpSocket shape this shim consumes -- see this file's header. */
function connectViaRealSocket (): ConnectFn {
  return async ({ host, port }) => {
    const socket = netConnect({ host, port })
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })
    const web = Duplex.toWeb(socket)
    const tcp: TcpSocket = {
      id: 'real-socket-bridge',
      closed: new Promise(() => {}),
      close: async () => { socket.destroy() },
      // Node's stream/web types are looser (ReadableStream<any>) than the
      // DOM lib type handles.ts uses -- the runtime shape is identical.
      readable: web.readable as ReadableStream<Uint8Array>,
      writable: web.writable as WritableStream<Uint8Array>,
      remoteAddress: host,
      remotePort: port,
      localAddress: '127.0.0.1',
      localPort: socket.localPort ?? 0,
      setNoDelay: async () => {},
      setKeepAlive: async () => {}
    }
    return tcp
  }
}

function collectBody (res: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Uint8Array[] = []
    res.on('data', (chunk: Uint8Array) => chunks.push(chunk))
    res.on('end', () => {
      const total = chunks.reduce((n, c) => n + c.length, 0)
      const out = new Uint8Array(total)
      let offset = 0
      for (const c of chunks) { out.set(c, offset); offset += c.length }
      resolve(new TextDecoder().decode(out))
    })
  })
}

let activeServer: { close: () => Promise<void> } | undefined

afterEach(async () => {
  await activeServer?.close()
  activeServer = undefined
})

describe('http/client.ts against a real node:http server', () => {
  it('completes a real GET request and parses a real Content-Length response', async () => {
    const server = await withServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('hello from a real server')
    })
    activeServer = server

    const http = createHttpModule({ connect: connectViaRealSocket(), defaultPort: server.port })
    const req = http.get({ host: '127.0.0.1', port: server.port, path: '/' })
    const res = await new Promise<IncomingMessage>((resolve) => req.once('response', resolve))

    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('text/plain')
    expect(await collectBody(res)).toBe('hello from a real server')
  })

  it('decodes a real chunked response identically to what a fixed-length one produces', async () => {
    const server = await withServer((_req, res) => {
      // No Content-Length given and more than one write(): Node's own http
      // server chooses Transfer-Encoding: chunked here, not this test.
      res.writeHead(200)
      res.write('chunk-one-')
      res.write('chunk-two')
      res.end()
    })
    activeServer = server

    const http = createHttpModule({ connect: connectViaRealSocket(), defaultPort: server.port })
    const req = http.get({ host: '127.0.0.1', port: server.port, path: '/' })
    const res = await new Promise<IncomingMessage>((resolve) => req.once('response', resolve))

    expect(res.headers['transfer-encoding']).toBe('chunked')
    expect(await collectBody(res)).toBe('chunk-one-chunk-two')
  })

  it('sends a real POST body the server receives byte-for-byte, chunked after write() as Node sends it', async () => {
    const server = await withServer((req, res) => {
      const parts: Uint8Array[] = []
      req.on('data', (chunk: Uint8Array) => parts.push(chunk))
      req.on('end', () => {
        const received = Buffer.concat(parts).toString('utf8')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ received, contentLength: req.headers['content-length'], coding: req.headers['transfer-encoding'] }))
      })
    })
    activeServer = server

    const http = createHttpModule({ connect: connectViaRealSocket(), defaultPort: server.port })
    const req = http.request({ host: '127.0.0.1', port: server.port, method: 'POST', path: '/echo' })
    req.write('hello ')
    req.end('world')
    const res = await new Promise<IncomingMessage>((resolve) => req.once('response', resolve))
    const parsed = JSON.parse(await collectBody(res)) as { received: string, contentLength?: string, coding?: string }

    expect(parsed.received).toBe('hello world')
    expect(parsed).toMatchObject({ coding: 'chunked' })
    expect(parsed.contentLength).toBeUndefined()
  })

  // Node writes these bodies bare, and the server reads them as the next request on the kept connection.
  it.each(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE'])('frames a %s body, so the server reads it as that request\'s body and nothing else', async (method) => {
    const seen: Array<{ method: string | undefined, url: string | undefined, body: string, length: string | undefined, coding: string | undefined }> = []
    const server = await withServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => { body += String(chunk) })
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, body, length: req.headers['content-length'], coding: req.headers['transfer-encoding'] })
        res.end()
      })
    })
    activeServer = server
    const http = createHttpModule({ connect: connectViaRealSocket(), defaultPort: server.port })
    const send = async (path: string, finish: (req: ReturnType<typeof http.request>) => void): Promise<void> => {
      const req = http.request({ host: '127.0.0.1', port: server.port, method, path })
      const res = new Promise<IncomingMessage>((resolve) => req.once('response', resolve))
      finish(req)
      await collectBody(await res)
    }
    await send('/whole', (req) => { req.end('hello') })
    await send('/written', (req) => { req.write('hel'); req.end('lo') })
    await send('/none', (req) => { req.end() })

    expect(seen).toEqual([
      { method, url: '/whole', body: 'hello', length: '5', coding: undefined },
      { method, url: '/written', body: 'hello', length: undefined, coding: 'chunked' },
      { method, url: '/none', body: '', length: undefined, coding: undefined }
    ])
  })

  it('refuses a body written after a head that could not say where it ends has gone out', async () => {
    const server = await withServer((_req, res) => { res.end() })
    activeServer = server
    const http = createHttpModule({ connect: connectViaRealSocket(), defaultPort: server.port })
    const req = http.request({ host: '127.0.0.1', port: server.port, method: 'GET', path: '/' })
    req.on('error', () => {})
    req.flushHeaders()
    expect(() => req.write('hello')).toThrow(expect.objectContaining({ code: 'ERR_HTTP_BODY_NOT_ALLOWED' }))
    req.destroy()
  })

  // The line goes out one byte a character: a character past a byte would arrive as a line break.
  it.each([['path', '/a\u010d\u010aX-Two: 1'], ['path', '/a\r\nX-Two: 1'], ['method', 'GET\u010d\u010a']])('refuses a %s assigned to a request that cannot stand in its first line', (field, value) => {
    const http = createHttpModule({ connect: async () => await new Promise<never>(() => {}), defaultPort: 80 })
    const req = http.request({ host: '127.0.0.1', path: '/' })
    req.on('error', () => {})
    ;(req as unknown as Record<string, string>)[field] = value
    expect(() => req.end()).toThrow(expect.objectContaining({ code: 'ERR_INVALID_CHAR' }))
    req.destroy()
  })

  it('reaches a real 404 and reads its body like any other status', async () => {
    const server = await withServer((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('not found here')
    })
    activeServer = server

    const http = createHttpModule({ connect: connectViaRealSocket(), defaultPort: server.port })
    const req = http.get({ host: '127.0.0.1', port: server.port, path: '/missing' })
    const res = await new Promise<IncomingMessage>((resolve) => req.once('response', resolve))

    expect(res.statusCode).toBe(404)
    expect(await collectBody(res)).toBe('not found here')
  })
})
