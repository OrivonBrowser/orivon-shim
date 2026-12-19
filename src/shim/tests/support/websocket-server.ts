// A WebSocket server for tests, written over `node:http`'s `upgrade` event and nothing else: each connection is
// handed to the test as a Peer that sends any frame it likes (a masked one, a reserved opcode, a fragment) and
// records every frame the client sends, unmasked, so a test reads what is on the wire. The handshake answer can be
// bent field by field.

import { createHash } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { Socket } from 'node:net'

const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export const acceptOf = (key: string): string => createHash('sha1').update(key + HANDSHAKE_GUID).digest('base64')

export interface ReceivedFrame {
  readonly fin: boolean
  readonly rsv: number
  readonly opcode: number
  readonly masked: boolean
  readonly payload: Buffer
}

export interface SendOptions {
  readonly fin?: boolean
  readonly rsv?: number
  readonly mask?: boolean
}

/** One frame as a server sends it (unmasked, unless the test asks for the violation). */
export function frameBytes (opcode: number, payload: Uint8Array | string, { fin = true, rsv = 0, mask = false }: SendOptions = {}): Buffer {
  const body = Buffer.from(payload)
  const head: number[] = [(fin ? 0x80 : 0) | (rsv << 4) | opcode]
  const maskBit = mask ? 0x80 : 0
  if (body.length < 126) head.push(maskBit | body.length)
  else if (body.length < 0x10000) head.push(maskBit | 126, body.length >> 8, body.length & 0xff)
  else {
    const length = Buffer.alloc(8)
    length.writeBigUInt64BE(BigInt(body.length))
    head.push(maskBit | 127, ...length)
  }
  let out = body
  if (mask) {
    const key = [1, 2, 3, 4]
    head.push(...key)
    out = Buffer.from(body.map((byte, i) => byte ^ (key[i % 4] as number)))
  }
  return Buffer.concat([Buffer.from(head), out])
}

export const closeBody = (code: number, reason = ''): Buffer => Buffer.concat([Buffer.from([code >> 8, code & 0xff]), Buffer.from(reason)])

/** Reads the frames of a client (always masked), keeping the bytes of a frame that is not whole yet. */
class ClientFrames {
  private pending = Buffer.alloc(0)

  push (chunk: Buffer): ReceivedFrame[] {
    this.pending = Buffer.concat([this.pending, chunk])
    const out: ReceivedFrame[] = []
    for (;;) {
      const buf = this.pending
      if (buf.length < 2) break
      let length = (buf[1] as number) & 0x7f
      let at = 2
      if (length === 126) { if (buf.length < 4) break; length = buf.readUInt16BE(2); at = 4 } else if (length === 127) { if (buf.length < 10) break; length = Number(buf.readBigUInt64BE(2)); at = 10 }
      const masked = ((buf[1] as number) & 0x80) !== 0
      const keyAt = at
      if (masked) at += 4
      if (buf.length < at + length) break
      const payload = Buffer.from(buf.subarray(at, at + length))
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] as number) ^ (buf[keyAt + (i % 4)] as number)
      out.push({ fin: ((buf[0] as number) & 0x80) !== 0, rsv: ((buf[0] as number) >> 4) & 7, opcode: (buf[0] as number) & 15, masked, payload })
      this.pending = buf.subarray(at + length)
    }
    return out
  }
}

export interface Peer {
  readonly socket: Socket
  readonly headers: IncomingHttpHeaders
  readonly url: string
  /** Every frame the client has sent, in order. */
  readonly frames: ReceivedFrame[]
  send (opcode: number, payload?: Uint8Array | string, options?: SendOptions): void
  /** Writes raw bytes: a frame cut in two, or a frame that is not one. */
  raw (bytes: Uint8Array | string): void
  /** The client sent its FIN. */
  readonly ended: Promise<void>
  /** The connection is closed. */
  readonly closed: Promise<void>
  /** Resolves once `count` frames have arrived. */
  waitForFrames (count: number): Promise<ReceivedFrame[]>
}

export interface HandshakeAnswer {
  /** Status line after `HTTP/1.1 `; default `101 Switching Protocols`. */
  readonly status?: string
  /** Replaces the Sec-WebSocket-Accept the key calls for. */
  readonly accept?: string
  readonly protocol?: string
  readonly extensions?: string
  /** Headers to leave out of the answer: `upgrade`, `connection`. */
  readonly omit?: readonly string[]
  /** Bytes written in the same chunk as the head. */
  readonly after?: Uint8Array
}

export interface TestServer {
  readonly port: number
  /** The handshake requests the server has seen, newest last. */
  readonly requests: Array<{ headers: IncomingHttpHeaders, url: string }>
  readonly peers: Peer[]
  close (): Promise<void>
}

/** Starts a server on loopback; each upgraded connection is passed to `onPeer`, and answered as `answer` says. */
export async function startWebSocketServer (onPeer: (peer: Peer) => void = () => {}, answer: HandshakeAnswer | ((headers: IncomingHttpHeaders) => HandshakeAnswer) = {}): Promise<TestServer> {
  const server: Server = createServer((_req, res) => { res.statusCode = 426; res.end('upgrade required') })
  const sockets = new Set<Socket>()
  const requests: TestServer['requests'] = []
  const peers: Peer[] = []
  server.on('upgrade', (req, socket: Socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    requests.push({ headers: req.headers, url: req.url ?? '' })
    const options = typeof answer === 'function' ? answer(req.headers) : answer
    const omit = new Set(options.omit ?? [])
    const lines = [`HTTP/1.1 ${options.status ?? '101 Switching Protocols'}`]
    if (!omit.has('upgrade')) lines.push('Upgrade: websocket')
    if (!omit.has('connection')) lines.push('Connection: Upgrade')
    lines.push(`Sec-WebSocket-Accept: ${options.accept ?? acceptOf(String(req.headers['sec-websocket-key']))}`)
    if (options.protocol !== undefined) lines.push(`Sec-WebSocket-Protocol: ${options.protocol}`)
    if (options.extensions !== undefined) lines.push(`Sec-WebSocket-Extensions: ${options.extensions}`)
    socket.write(Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`), Buffer.from(options.after ?? [])]))

    const frames: ReceivedFrame[] = []
    const reader = new ClientFrames()
    let wake = (): void => {}
    socket.on('data', (chunk: Buffer) => { frames.push(...reader.push(chunk)); wake() })
    const peer: Peer = {
      socket,
      headers: req.headers,
      url: req.url ?? '',
      frames,
      send: (opcode, payload = '', sendOptions) => { socket.write(frameBytes(opcode, payload, sendOptions)) },
      raw: (bytes) => { socket.write(bytes) },
      ended: new Promise<void>((resolve) => socket.once('end', () => resolve())),
      closed: new Promise<void>((resolve) => socket.once('close', () => resolve())),
      waitForFrames: async (count) => {
        while (frames.length < count) await new Promise<void>((resolve) => { wake = resolve })
        return frames
      }
    }
    peers.push(peer)
    onPeer(peer)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a TCP address')
  return {
    port: address.port,
    requests,
    peers,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
