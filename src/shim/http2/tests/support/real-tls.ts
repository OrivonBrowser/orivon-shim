// `orivon.net.connectSecure` and `listenSecure` over real `node:tls` on loopback, as ../../../tests/support/real-tcp-*.ts
// give `connect` and `listen`: the handshake happens here, and the shim sees the plaintext streams and what it established.

import { connect as connectReal, createServer as createRealServer, type ConnectionOptions, type TLSSocket } from 'node:tls'
import type { TcpServer, TcpSocket } from '../../../../contracts/handles.js'

function socketOf (raw: TLSSocket): TcpSocket {
  let ended = false
  const readable = new ReadableStream<Uint8Array>({
    start (controller) {
      raw.on('data', (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk))
        if ((controller.desiredSize ?? 0) <= 0) raw.pause()
      })
      raw.on('end', () => { ended = true; controller.close() })
      raw.on('close', () => { if (!ended) { ended = true; controller.error(new Error('connection reset')) } })
    },
    pull () { raw.resume() },
    cancel () { raw.destroy() }
  }, { highWaterMark: 64 * 1024, size: (chunk) => chunk.byteLength })
  const writable = new WritableStream<Uint8Array>({
    write: async (chunk) => await new Promise<void>((resolve, reject) => { raw.write(chunk, (error) => (error == null ? resolve() : reject(error))) }),
    close: async () => await new Promise<void>((resolve) => { raw.end(() => resolve()) }),
    abort: () => { raw.destroy() }
  })
  return {
    id: 'real-tls-socket',
    closed: new Promise<void>((resolve) => raw.once('close', () => resolve())),
    close: async () => { raw.destroy() },
    readable,
    writable,
    remoteAddress: raw.remoteAddress ?? '127.0.0.1',
    remotePort: raw.remotePort ?? 0,
    localAddress: raw.localAddress ?? '127.0.0.1',
    localPort: raw.localPort ?? 0,
    setNoDelay: async (noDelay) => { raw.setNoDelay(noDelay) },
    setKeepAlive: async (enable, delay) => { raw.setKeepAlive(enable, delay) }
  }
}

function certificateOf (raw: TLSSocket): object | null {
  const cert = raw.getPeerCertificate()
  if (cert === undefined || cert.raw === undefined) return null
  return {
    subject: { ...cert.subject }, issuer: { ...cert.issuer }, subjectaltname: cert.subjectaltname, valid_from: cert.valid_from, valid_to: cert.valid_to,
    serialNumber: cert.serialNumber, fingerprint: cert.fingerprint, fingerprint256: cert.fingerprint256, raw: new Uint8Array(cert.raw)
  }
}

function handshakeOf (raw: TLSSocket): object {
  return { authorized: raw.authorized, alpnProtocol: raw.alpnProtocol ?? false, servername: (raw as { servername?: string | false }).servername ?? false, peerCertificate: certificateOf(raw) }
}

export async function connectSecureViaReal (options: { host: string, port: number, ca?: string | string[], rejectUnauthorized?: boolean, servername?: string, alpnProtocols?: string[] }): Promise<TcpSocket> {
  // `allowHalfOpen` is a socket option `tls.connect` passes on and its types leave out.
  const asked: ConnectionOptions & { allowHalfOpen: boolean } = {
    host: options.host, port: options.port, allowHalfOpen: true, ca: options.ca, rejectUnauthorized: options.rejectUnauthorized ?? true,
    servername: options.servername, ALPNProtocols: options.alpnProtocols
  }
  const raw = connectReal(asked)
  await new Promise<void>((resolve, reject) => {
    raw.once('secureConnect', resolve)
    raw.once('error', reject)
  })
  raw.on('error', () => {})
  return Object.assign(socketOf(raw), handshakeOf(raw))
}

export async function listenSecureViaReal (options: { port: number, cert?: string | string[], key?: string | string[], alpnProtocols?: string[] }): Promise<TcpServer> {
  const real = createRealServer({ cert: options.cert, key: options.key, ALPNProtocols: options.alpnProtocols, allowHalfOpen: true })
  const accepted = new Set<TLSSocket>()
  const queue: TcpSocket[] = []
  let controller!: ReadableStreamDefaultController<TcpSocket>
  let asked = false
  const deliver = (): void => {
    if (!asked || queue.length === 0) return
    asked = false
    controller.enqueue(queue.shift() as TcpSocket)
  }
  const connections = new ReadableStream<TcpSocket>({
    start (c) { controller = c },
    pull () { asked = true; deliver() }
  }, new CountQueuingStrategy({ highWaterMark: 0 }))
  real.on('secureConnection', (raw) => {
    accepted.add(raw)
    raw.on('error', () => {})
    raw.once('close', () => accepted.delete(raw))
    queue.push(Object.assign(socketOf(raw), handshakeOf(raw)))
    deliver()
  })
  await new Promise<void>((resolve, reject) => {
    real.once('error', reject)
    real.listen(options.port, '127.0.0.1', resolve)
  })
  const address = real.address()
  if (address === null || typeof address === 'string') throw new Error('expected a TCP address from listen')
  return {
    id: 'real-tls-server',
    closed: new Promise<void>((resolve) => real.once('close', () => resolve())),
    close: async () => {
      for (const raw of accepted) raw.destroy()
      await new Promise<void>((resolve) => real.close(() => resolve()))
    },
    connections,
    localAddress: '127.0.0.1',
    localPort: address.port
  }
}
