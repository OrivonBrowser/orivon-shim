// `_connectionListener` beside Node 24.11.1's own: called on any emitter with a duplex socket, it serves HTTP on it, as
// `mitm` and `httpolyglot` use it.

import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { duplexPair, type Duplex } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import shimHttp from '../http.js'
import { Server } from '../server.js'
import { startServer, stopServers } from '../../tests/support/http-server-harness.js'

const nodeHttp = createRequire(import.meta.url)('node:http') as typeof shimHttp

afterEach(stopServers)

// Node's listener needs the two classes on the emitter, as `mitm` sets them; this package's defaults to `http`'s.
const nodeRequire = createRequire(import.meta.url)
const nodeClasses = {
  [(nodeRequire('node:_http_server') as { kServerResponse: symbol }).kServerResponse]: (nodeHttp as any).ServerResponse,
  [(nodeRequire('node:_http_common') as { kIncomingMessage: symbol }).kIncomingMessage]: (nodeHttp as any).IncomingMessage
}

type Listener = (this: unknown, socket: unknown) => void

/** What a plain emitter and the peer of its socket see of a request. */
async function exchange (listener: Listener, fields: Record<string, unknown>, request: string): Promise<unknown> {
  const [client, server] = duplexPair()
  const emitter = Object.assign(new EventEmitter(), fields)
  const events: unknown[] = []
  emitter.on('request', (req: any, res: any) => {
    events.push(['request', req.method, req.url, req.headers, req.socket === server, (server as any).server === emitter])
    const body: string[] = []
    req.on('data', (chunk: Buffer) => body.push(chunk.toString()))
    req.on('end', () => { events.push(['end', body.join('')]); res.sendDate = false; res.end('done') })
  })
  emitter.on('clientError', (error: any, socket: unknown) => { events.push(['clientError', error.code, socket === server]); server.end() })
  let reply = ''
  const closed = new Promise<void>((resolve) => {
    client.on('data', (chunk: Buffer) => { reply += chunk.toString(); if (reply.endsWith('done') || reply.includes('400')) resolve() })
    client.on('end', () => resolve())
  })
  listener.call(emitter, server)
  client.write(request)
  await closed
  client.destroy()
  return [events, reply.replace(/\r\n(Connection|Keep-Alive): [^\r]*/g, '')]
}

describe('_connectionListener', () => {
  it('is what a Server listens to \'connection\' with, under Node\'s name', () => {
    const server = new Server()
    expect(server.listeners('connection')).toEqual([shimHttp._connectionListener])
    expect([shimHttp._connectionListener.name, shimHttp._connectionListener.length]).toEqual([(nodeHttp as any)._connectionListener.name, 1])
  })

  it('serves a duplex stream for a plain emitter as Node does', async () => {
    const requests = [
      'POST /p HTTP/1.1\r\nHost: h\r\nContent-Length: 2\r\n\r\nhi',
      'GET /no-host HTTP/1.1\r\n\r\n',
      'NOPE\r\n\r\n'
    ]
    for (const request of requests) {
      expect(await exchange(shimHttp._connectionListener as unknown as Listener, {}, request))
        .toEqual(await exchange((nodeHttp as any)._connectionListener, nodeClasses, request))
    }
  })

  it('builds the classes the emitter keeps under http\'s symbols', async () => {
    const { kServerResponse } = await import('../server-symbols.js')
    const { ServerResponse } = await import('../server-response.js')
    class Marked extends ServerResponse {
      override end (): this { return super.end('marked done') as this }
    }
    const [, reply] = await exchange(shimHttp._connectionListener as unknown as Listener, { [kServerResponse]: Marked }, 'GET / HTTP/1.1\r\n\r\n') as [unknown, string]
    expect(reply).toContain('marked done')
  })

  it('serves a socket a Server is handed by emit(\'connection\'), and one it is called on directly', async () => {
    const { server } = await startServer((req, res) => { res.end(`got ${req.url ?? ''}`) })
    for (const hand of [(socket: Duplex) => server.emit('connection', socket), (socket: Duplex) => shimHttp._connectionListener.call(server, socket as never)]) {
      const [client, peer] = duplexPair()
      hand(peer)
      const reply = await new Promise<string>((resolve) => {
        let text = ''
        client.on('data', (chunk: Buffer) => { text += chunk.toString(); if (text.includes('got /x')) resolve(text) })
        client.write('GET /x HTTP/1.1\r\nHost: h\r\n\r\n')
      })
      expect(reply).toContain('200 OK')
      client.destroy()
    }
  })
})
