// Proxies on loopback for the tests of a session's proxy: each records what it was asked for, and reaches the target
// on this computer whatever name it was given, so a test needs no name that resolves. `orivon.net.connect` is a real
// socket to the hosts a test grants, and refused for any other, as the browser refuses one.

import http from 'node:http'
import https from 'node:https'
import { connect as netConnect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import * as certs from '../../../shim/tls-engine/tests/fixtures/certs.js'
import { openSocket } from './granted-http.js'

export interface FakeProxy {
  readonly port: number
  /** `host:port` of each target asked for. */
  readonly targets: string[]
  /** The head of each request, or the name and password given. */
  readonly heads: string[]
  close: () => Promise<void>
}

export interface Login { readonly username: string, readonly password: string }

const open: Array<() => Promise<void>> = []
export async function closeAll (): Promise<void> { await Promise.all(open.splice(0).map(async (close) => { await close() })) }

async function listening (server: Server): Promise<{ port: number, close: () => Promise<void> }> {
  const sockets = new Set<Socket>()
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const close = async (): Promise<void> => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
  open.push(close)
  return { port: (server.address() as AddressInfo).port, close }
}

/** Joins `client` to the loopback port `port`, `first` written to the client once it is reached. */
function join (client: Socket, port: number, first: Uint8Array | string, rest?: Uint8Array): void {
  const upstream = netConnect(port, '127.0.0.1', () => {
    client.write(first)
    if (rest !== undefined && rest.length > 0) upstream.write(rest)
    client.pipe(upstream).pipe(client)
  })
  upstream.on('error', () => client.destroy())
  client.on('close', () => upstream.destroy())
}

const basic = (login: Login): string => `Basic ${Buffer.from(`${login.username}:${login.password}`).toString('base64')}`

/**
 * An HTTP proxy, over TLS where `secure`: `CONNECT` tunnels, and a request in absolute form is answered by asking the
 * target. `login` makes it answer `407` (with `scheme`) until the right name and password come.
 */
export async function httpProxy (options: { secure?: boolean, login?: Login, scheme?: string } = {}): Promise<FakeProxy> {
  const targets: string[] = []
  const heads: string[] = []
  const allowed = (headers: http.IncomingHttpHeaders): boolean => options.login === undefined || headers['proxy-authorization'] === basic(options.login)
  const asks = `${options.scheme ?? 'Basic'} realm="test proxy"`
  const forward = (request: http.IncomingMessage, response: http.ServerResponse): void => {
    heads.push(`${String(request.method)} ${String(request.url)} ${JSON.stringify(request.headers)}`)
    if (!allowed(request.headers)) {
      response.writeHead(407, { 'proxy-authenticate': asks })
      response.end('proxy wants a password')
      return
    }
    const url = new URL(request.url ?? '')
    targets.push(`${url.hostname}:${url.port === '' ? '80' : url.port}`)
    const upstream = http.request({ host: '127.0.0.1', port: url.port, method: request.method, path: `${url.pathname}${url.search}`, headers: request.headers }, (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(response)
    })
    upstream.on('error', () => response.destroy())
    request.pipe(upstream)
  }
  const server = options.secure === true ? https.createServer({ key: certs.SERVER_KEY, cert: certs.SERVER_CERT }, forward) : http.createServer(forward)
  server.on('connect', (request, client: Socket, head: Buffer) => {
    heads.push(`CONNECT ${String(request.url)} ${JSON.stringify(request.headers)}`)
    client.on('error', () => {})
    if (!allowed(request.headers)) {
      client.end(`HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: ${asks}\r\nContent-Length: 0\r\n\r\n`)
      return
    }
    targets.push(String(request.url))
    join(client, Number(String(request.url).split(':').pop()), 'HTTP/1.1 200 Connection Established\r\n\r\n', head)
  })
  return { ...await listening(server), targets, heads }
}

/** A SOCKS 5 proxy; with `login`, it asks for that name and password. `reply` is its answer's code, 0 for success. */
export async function socks5Proxy (options: { login?: Login, reply?: number } = {}): Promise<FakeProxy> {
  const targets: string[] = []
  const heads: string[] = []
  const server = createServer((client) => {
    let got = Buffer.alloc(0)
    let state: 'hello' | 'login' | 'request' = 'hello'
    const onData = (chunk: Buffer): void => {
      got = Buffer.concat([got, chunk])
      if (state === 'hello' && got.length >= 2 + (got[1] ?? 0)) {
        const methods = [...got.subarray(2, 2 + got[1]!)]
        got = got.subarray(2 + got[1]!)
        const method = options.login === undefined ? 0 : 2
        client.write(Buffer.from([5, methods.includes(method) ? method : 0xff]))
        state = options.login === undefined ? 'request' : 'login'
      } else if (state === 'login' && got.length >= 2 && got.length >= 3 + got[1]! + (got[2 + got[1]!] ?? 0)) {
        const name = got.subarray(2, 2 + got[1]!).toString()
        const password = got.subarray(3 + got[1]!, 3 + got[1]! + got[2 + got[1]!]!).toString()
        heads.push(`${name}:${password}`)
        got = Buffer.alloc(0)
        const ok = name === options.login?.username && password === options.login.password
        client.write(Buffer.from([1, ok ? 0 : 1]))
        if (!ok) client.end()
        state = 'request'
      } else if (state === 'request' && got.length >= 7) {
        const type = got[3]!
        const length = type === 1 ? 4 : type === 4 ? 16 : got[4]!
        const start = type === 3 ? 5 : 4
        if (got.length < start + length + 2) return
        const address = got.subarray(start, start + length)
        const host = type === 3 ? address.toString() : [...address].join('.')
        const port = got.readUInt16BE(start + length)
        targets.push(`${host}:${String(port)}`)
        const code = options.reply ?? 0
        const answer = Buffer.from([5, code, 0, 1, 127, 0, 0, 1, 0, 0])
        client.removeListener('data', onData)
        if (code !== 0) client.end(answer)
        else join(client, port, answer, got.subarray(start + length + 2))
      }
    }
    client.on('data', onData)
  })
  return { ...await listening(server), targets, heads }
}

export async function socks4Proxy (): Promise<FakeProxy> {
  const targets: string[] = []
  const server = createServer((client) => {
    client.once('data', (got: Buffer) => {
      const port = got.readUInt16BE(2)
      targets.push(`${[...got.subarray(4, 8)].join('.')}:${String(port)}`)
      join(client, port, Buffer.from([0, 0x5a, 0, 0, 0, 0, 0, 0]))
    })
  })
  return { ...await listening(server), targets, heads: [] }
}

/** `orivon.net.connectSecure` on this computer: the browser's TLS, which trusts the tests' own authority. */
export function grantedConnectSecure (granted: () => readonly string[], dials: string[]): (given: { host?: string, port?: number, servername?: string }) => Promise<unknown> {
  return async ({ host, port, servername }) => {
    const target = `${String(host)}:${String(port)}`
    dials.push(target)
    if (!granted().includes(target)) throw Object.assign(new Error('no permission of this site covers that host'), { name: 'OrivonError', code: 'denied' })
    const socket = tlsConnect({ host: '127.0.0.1', port: Number(port), ca: certs.CA, servername: servername ?? 'localhost' })
    return await openSocket('127.0.0.1', Number(port), socket, 'secureConnect')
  }
}

/** `orivon.net.connect` on this computer: the hosts in `granted` (`host:port`) reach loopback, any other is refused. */
export function grantedConnect (granted: () => readonly string[], dials: string[]): (given: { host?: string, port?: number }) => Promise<unknown> {
  return async ({ host, port }) => {
    const target = `${String(host)}:${String(port)}`
    dials.push(target)
    if (!granted().includes(target)) throw Object.assign(new Error('no permission of this site covers that host'), { name: 'OrivonError', code: 'denied' })
    return await openSocket('127.0.0.1', Number(port))
  }
}
