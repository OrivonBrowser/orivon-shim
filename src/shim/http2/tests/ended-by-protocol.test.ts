// A connection nghttp2 ends on its own (a frame over the size limit, a header block that does not decompress) is closed,
// not left paused. Node 24 sends the GOAWAY and keeps the socket, which then lasts as long as the process.

import { once } from 'node:events'
import * as net from 'node:net'
import { beforeAll, describe, expect, it } from 'vitest'
import * as http2 from '../../polyfills/http2.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } }
})

function frame (type: number, flags: number, id: number, payload: Uint8Array, length = payload.length): Buffer {
  const head = Buffer.alloc(9)
  head.writeUIntBE(length, 0, 3)
  head[3] = type
  head[4] = flags
  head.writeUInt32BE(id, 5)
  return Buffer.concat([head, payload])
}

const SETTINGS = frame(4, 0, 0, Buffer.alloc(0))
const BROKEN: Array<[string, Buffer]> = [
  ['a frame longer than the setting allows', frame(0, 0, 1, Buffer.alloc(0), 100_000)],
  ['a header block that does not decompress', frame(1, 0x5, 1, Buffer.from([0xff, 0xff, 0xff, 0xff, 0x0f]))]
]

/** The GOAWAY the peer was told, and that the connection was closed. */
async function ended (socket: net.Socket): Promise<number> {
  const bytes: Buffer[] = []
  socket.on('data', (chunk) => { bytes.push(chunk) })
  socket.on('error', () => {})
  await once(socket, 'close')
  const all = Buffer.concat(bytes)
  for (let at = all.subarray(0, 3).toString() === 'PRI' ? 24 : 0; at + 9 <= all.length; at += 9 + all.readUIntBE(at, 3)) if (all[at + 3] === 7) return all.readUInt32BE(at + 13)
  return -1
}

describe.each(BROKEN)('%s', (_name, broken) => {
  it('closes a server\'s connection', async () => {
    const server: any = http2.createServer()
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const socket = net.connect(server.address().port, '127.0.0.1')
    const code = ended(socket)
    socket.write(Buffer.concat([Buffer.from('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n'), SETTINGS, broken]))
    expect(await code).toBeGreaterThan(0)
    await new Promise<void>((resolve) => { server.close(() => resolve()) })
  }, 5000)

  it('closes a client\'s connection', async () => {
    let told: Promise<number> | undefined
    const server = net.createServer((socket) => {
      told = ended(socket)
      socket.write(Buffer.concat([SETTINGS, broken]))
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const session: any = http2.connect(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`)
    session.on('error', () => {})
    await new Promise<void>((resolve) => { session.on('close', () => resolve()) })
    expect(await told!).toBeGreaterThan(0)
    server.close()
  }, 5000)
})
