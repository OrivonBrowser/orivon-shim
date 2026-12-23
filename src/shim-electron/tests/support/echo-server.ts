// A WebSocket server on loopback: it answers a handshake (403 for `/no`) and sends each short text frame back.

import { createHash } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { SERVER_CERT, SERVER_KEY } from '../../../shim/tls-engine/tests/fixtures/certs.js'

export interface Echo {
  readonly url: string
  readonly port: number
  /** The headers of each handshake the server read. */
  readonly seen: IncomingHttpHeaders[]
  close: () => Promise<void>
}

/** `secure` answers over TLS, with the certificate the tests' own authority signs for `localhost`. */
export async function echoServer (secure = false): Promise<Echo> {
  const seen: IncomingHttpHeaders[] = []
  const open = new Set<Duplex>()
  const server: Server = secure ? createHttpsServer({ key: SERVER_KEY, cert: SERVER_CERT }) as unknown as Server : createServer()
  server.on('upgrade', (request: IncomingMessage, socket: Duplex) => {
    seen.push(request.headers)
    open.add(socket)
    socket.on('error', () => {})
    if (request.url === '/no') { socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return }
    const accept = createHash('sha1').update(`${String(request.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    const protocol = request.headers['sec-websocket-protocol']?.split(',')[0]
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n` +
      `${protocol === undefined ? '' : `Sec-WebSocket-Protocol: ${protocol}\r\n`}Set-Cookie: kept=yes\r\n\r\n`)
    socket.on('data', (frame: Buffer) => {
      const opcode = frame[0]! & 0x0f
      const length = frame[1]! & 0x7f
      const mask = frame.subarray(2, 6)
      const payload = frame.subarray(6, 6 + length).map((byte, at) => byte ^ mask[at % 4]!)
      socket.write(Buffer.concat([Buffer.from([0x80 | opcode, length]), payload]))
      if (opcode === 8) socket.end()
    })
  })
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
  const { port } = server.address() as AddressInfo
  return {
    url: `${secure ? 'wss' : 'ws'}://${secure ? 'localhost' : '127.0.0.1'}:${String(port)}`,
    port,
    seen,
    close: async () => { await new Promise<void>((done) => { for (const each of open) each.destroy(); server.close(() => { done() }) }) }
  }
}
