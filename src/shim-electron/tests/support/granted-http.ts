// The shim's own `http` client over loopback, for the tests of a request the shim sends for an app. A dial to a host
// and port the site was granted opens a real socket on this computer; any other is refused as the browser refuses
// one, with `denied`, which the shim's socket turns into Node's `EACCES` before anything is sent. `https` is the same
// plain client: the tests' servers speak http, and nothing here reaches another computer.

import http from 'node:http'
import { connect as netConnect, type AddressInfo, type Socket } from 'node:net'
import { Duplex } from 'node:stream'
import { createHttpModule } from '../../../shim/http/client.js'
import type { TcpSocket } from '../../../contracts/handles.js'
import type { NodeLayer } from '../../client-fetch.js'

export interface Seen { method: string, url: string, headers: http.IncomingHttpHeaders, body: string }

export interface Served {
  readonly origin: string
  readonly port: number
  /** Every request the server read, in order. */
  readonly seen: Seen[]
  close: () => Promise<void>
}

/** A loopback server that answers each request with `answer`, after it has read the body. */
export async function serve (answer: (request: http.IncomingMessage, response: http.ServerResponse, seen: Seen) => void): Promise<Served> {
  const seen: Seen[] = []
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const entry: Seen = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks).toString() }
      seen.push(entry)
      answer(request, response, entry)
    })
  })
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    port,
    seen,
    close: async () => { await new Promise<void>((done) => { server.closeAllConnections(); server.close(() => { done() }) }) }
  }
}

/** A real loopback socket in the shape `orivon.net` answers a dial with. */
export async function openSocket (host: string, port: number, socket: Socket = netConnect({ host, port }), connected: string = 'connect'): Promise<TcpSocket> {
  await new Promise<void>((resolve, reject) => {
    socket.once(connected, resolve)
    socket.once('error', reject)
  })
  const web = Duplex.toWeb(socket)
  return {
    id: 'loopback-socket',
    closed: new Promise<void>((resolve) => socket.once('close', () => { resolve() })),
    close: async () => { socket.destroy() },
    readable: web.readable as ReadableStream<Uint8Array>,
    writable: web.writable as WritableStream<Uint8Array>,
    remoteAddress: host,
    remotePort: port,
    localAddress: '127.0.0.1',
    localPort: socket.localPort ?? 0,
    setNoDelay: async () => {},
    setKeepAlive: async () => {}
  }
}

export interface Granted {
  readonly layer: NodeLayer
  /** Every dial, as `host:port`, granted or not. */
  readonly dials: string[]
}

/** The realm's Node layer as the runtime script gives it, with the site granted `hosts` (`host:port`) and nothing else. */
export function grantedHttp (hosts: readonly string[]): Granted {
  const dials: string[] = []
  const connect = async ({ host, port }: { host?: string, port?: number }): Promise<TcpSocket> => {
    const target = `${String(host)}:${String(port)}`
    dials.push(target)
    if (!hosts.includes(target)) throw Object.assign(new Error('no permission of this site covers that host'), { name: 'OrivonError', code: 'denied' })
    return await openSocket(String(host), Number(port))
  }
  const client = createHttpModule({ connect, defaultPort: 80 })
  return { layer: { http: client, https: client }, dials }
}
