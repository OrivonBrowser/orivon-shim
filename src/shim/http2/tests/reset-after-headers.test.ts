// Requests that arrived together with the reset of their connection: each handler runs on a stream it can still answer,
// as under Node, where its callbacks run before the reset is seen.

import { Duplex } from 'node:stream'
import { describe, expect, it } from 'vitest'
import * as http2 from '../../polyfills/http2.js'

function headers (id: number, extra: number[] = []): Buffer {
  // :method GET, :scheme http, :path /, :authority a, then `extra`.
  const block = Buffer.from([0x82, 0x86, 0x84, 0x41, 0x01, 0x61, ...extra])
  const head = Buffer.alloc(9)
  head.writeUIntBE(block.length, 0, 3)
  head[3] = 1
  head[4] = 0x5
  head.writeUInt32BE(id, 5)
  return Buffer.concat([head, block])
}

const CONTINUE = [0x0f, 0x08, 0x0c, ...Buffer.from('100-continue')]

describe.each([['a plain request', []], ['one that expects 100-continue', CONTINUE]])('%s', (_name, extra) => {
  it.each(['error', 'close'])('reaches its handler before the socket\'s \'%s\' destroys it', async (how) => {
    const server: any = http2.createServer()
    const seen: Array<boolean | string> = []
    server.on('request', (request: any, response: any) => {
      try {
        seen.push(request.stream.destroyed)
        response.end('ok')
      } catch (error) {
        seen.push((error as Error).message)
      }
    })
    const socket = new Duplex({ read () {}, write (_chunk, _encoding, done) { done() } })
    server.emit('connection', socket)
    await new Promise((resolve) => setTimeout(resolve, 20))
    socket.emit('data', Buffer.concat([Buffer.from('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n'), Buffer.from([0, 0, 0, 4, 0, 0, 0, 0, 0]), ...[1, 3, 5, 7].map((id) => headers(id, extra))]))
    socket.destroy(how === 'error' ? Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) : undefined)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(seen).toEqual([false, false, false, false])
  })
})
