// A connection through a proxy, over the realm's `net` and `tls`: SOCKS 5 (with a name and password or without; the
// target's name is sent and never looked up here), SOCKS 4 (the name is looked up first, as Chromium does), and HTTP
// `CONNECT` to an `http` or `https` proxy. The connection to the proxy itself is an ordinary connection of the site,
// under its network permission. A refusal or a proxy that cannot be reached fails with Chromium's `net::ERR_` name.
// A password goes into the bytes sent to the proxy and nowhere else: no message here repeats one.

import { Buffer } from 'buffer'
import { addressBytes, type ProxyServer } from './proxy-rules.js'

export interface ProxySocket {
  on: (event: string, listener: (value: any) => void) => unknown
  once: (event: string, listener: (value: any) => void) => unknown
  removeListener: (event: string, listener: (value: any) => void) => unknown
  write: (chunk: Uint8Array | string) => unknown
  unshift?: ((chunk: Uint8Array) => unknown) | undefined
  destroy: (error?: Error) => unknown
}

/** The realm's `net`, `tls` and `dns`, as far as a proxy is reached through them. */
export interface ProxyLayer {
  readonly net: { connect: (options: any) => any }
  readonly tls: { connect: (options: any) => any }
  readonly dns: { lookup: (host: string, options: any, callback: (error: Error | null, address: string) => void) => void }
}

export interface Credentials { readonly username: string, readonly password: string }

/** What a proxy asks for, as `'login'`'s `authInfo` has it. */
export interface ProxyChallenge {
  readonly isProxy: true
  readonly scheme: string
  readonly host: string
  readonly port: number
  readonly realm: string
}

export interface ProxyAuth {
  /** The name and password last accepted by `server`, sent without asking. */
  readonly known: () => Credentials | undefined
  /** Asks the app; `undefined` where it gives none. */
  readonly ask: (challenge: ProxyChallenge) => Promise<Credentials | undefined>
  readonly keep: (given: Credentials | undefined) => void
}

export interface TunnelOptions {
  readonly layer: ProxyLayer
  readonly auth: ProxyAuth
  readonly userAgent: string
}

const MAX_HEAD = 64 * 1024
const MAX_ASKS = 3

/** A failure of the proxy: `netError` is what Chromium names it, and `cause` what failed underneath. */
export function proxyError (netError: string, cause?: unknown): Error & { readonly netError: string } {
  return Object.assign(new Error(netError, cause === undefined ? undefined : { cause }), { netError })
}

/** Whether Chromium goes on to the next proxy of the list after this failure. */
export function fallsBack (error: unknown): boolean {
  const name = (error as { netError?: unknown } | null)?.netError
  return name === 'net::ERR_PROXY_CONNECTION_FAILED' || name === 'net::ERR_SOCKS_CONNECTION_FAILED' || name === 'net::ERR_PROXY_CERTIFICATE_INVALID'
}

/** A socket to the proxy itself: TCP, and TLS over it for an `https` proxy. */
export async function dialProxy (server: ProxyServer, layer: ProxyLayer): Promise<ProxySocket> {
  return await new Promise((resolve, reject) => {
    const secure = server.scheme === 'https'
    let socket: ProxySocket
    const fail = (error: unknown): void => {
      socket?.destroy()
      const code = (error as { code?: unknown } | null)?.code
      reject(proxyError(secure && typeof code === 'string' && /CERT|ALTNAME|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code) ? 'net::ERR_PROXY_CERTIFICATE_INVALID' : 'net::ERR_PROXY_CONNECTION_FAILED', error))
    }
    try {
      socket = secure
        ? layer.tls.connect({ host: server.host, port: server.port, servername: addressBytes(server.host) === undefined ? server.host : '' })
        : layer.net.connect({ host: server.host, port: server.port })
    } catch (error) {
      fail(error)
      return
    }
    socket.once('error', fail)
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      socket.removeListener('error', fail)
      resolve(socket)
    })
  })
}

/**
 * Reads a socket a piece at a time: `take` is asked about what has arrived until it says how many bytes it used.
 * Whatever came after them is put back for who reads the socket next.
 */
async function read (socket: ProxySocket, netError: string, take: (got: Buffer) => number | undefined): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    let got = Buffer.alloc(0)
    const done = (): void => {
      socket.removeListener('data', onData)
      socket.removeListener('error', onError)
      socket.removeListener('end', onEnd)
      socket.removeListener('close', onEnd)
    }
    const onError = (error: unknown): void => { done(); reject(proxyError(netError, error)) }
    const onEnd = (): void => { done(); reject(proxyError(netError)) }
    const onData = (chunk: Uint8Array): void => {
      got = Buffer.concat([got, chunk])
      const used = take(got)
      if (used === undefined) {
        if (got.length > MAX_HEAD) onEnd()
        return
      }
      done()
      if (got.length > used) socket.unshift?.(got.subarray(used))
      resolve(got.subarray(0, used))
    }
    socket.on('error', onError)
    socket.on('end', onEnd)
    socket.on('close', onEnd)
    socket.on('data', onData)
  })
}

const exactly = (count: number) => (got: Buffer): number | undefined => got.length >= count ? count : undefined

/** The `Proxy-Authenticate` of an answer's head, as a Basic challenge; throws for a proxy that wants another scheme. */
export function basicRealm (headers: readonly string[]): string {
  const basic = headers.find((value) => /^\s*basic\b/i.test(value))
  if (basic === undefined) throw proxyError('net::ERR_PROXY_AUTH_UNSUPPORTED')
  return /realm="([^"]*)"/i.exec(basic)?.[1] ?? ''
}

export const basicHeader = (given: Credentials): string => `Basic ${Buffer.from(`${given.username}:${given.password}`).toString('base64')}`

const challengeOf = (server: ProxyServer, scheme: string, realm: string): ProxyChallenge => ({ isProxy: true, scheme, host: server.host, port: server.port, realm })

/** `CONNECT target`, over a socket to an `http` or `https` proxy, asking for a password where the proxy wants one. */
async function connectHttp (server: ProxyServer, target: string, options: TunnelOptions): Promise<ProxySocket> {
  let credentials = options.auth.known()
  for (let asked = 0; ; asked++) {
    const socket = await dialProxy(server, options.layer)
    try {
      const lines = [`CONNECT ${target} HTTP/1.1`, `Host: ${target}`, 'Proxy-Connection: keep-alive']
      if (options.userAgent !== '') lines.push(`User-Agent: ${options.userAgent.replace(/[\r\n]/g, '')}`)
      if (credentials !== undefined) lines.push(`Proxy-Authorization: ${basicHeader(credentials)}`)
      const answered = read(socket, 'net::ERR_TUNNEL_CONNECTION_FAILED', (got) => {
        const end = got.indexOf('\r\n\r\n')
        return end === -1 ? undefined : end + 4
      })
      socket.write(`${lines.join('\r\n')}\r\n\r\n`)
      const head = (await answered).toString('latin1').split('\r\n')
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head[0] ?? '')?.[1])
      if (status === 200) {
        if (credentials !== undefined) options.auth.keep(credentials)
        return socket
      }
      if (status !== 407) throw proxyError('net::ERR_TUNNEL_CONNECTION_FAILED')
      const realm = basicRealm(head.filter((line) => /^proxy-authenticate:/i.test(line)).map((line) => line.slice(line.indexOf(':') + 1)))
      options.auth.keep(undefined)
      if (asked >= MAX_ASKS) throw proxyError('net::ERR_TUNNEL_CONNECTION_FAILED')
      // Closed before the app is asked: the proxy may drop it meanwhile, with nobody listening. It is made again.
      socket.destroy()
      credentials = await options.auth.ask(challengeOf(server, 'basic', realm))
      if (credentials === undefined) throw proxyError('net::ERR_TUNNEL_CONNECTION_FAILED')
    } catch (error) {
      socket.destroy()
      throw error
    }
  }
}

/** The SOCKS 5 negotiation (RFC 1928, 1929), the name sent as written. */
async function connectSocks5 (server: ProxyServer, host: string, port: number, options: TunnelOptions): Promise<ProxySocket> {
  const failed = 'net::ERR_SOCKS_CONNECTION_FAILED'
  let credentials = options.auth.known()
  for (let asked = 0; ; asked++) {
    const socket = await dialProxy(server, options.layer)
    const exchange = async (bytes: number[] | Buffer, take: (got: Buffer) => number | undefined): Promise<Buffer> => {
      const answered = read(socket, failed, take)
      socket.write(Buffer.from(bytes))
      return await answered
    }
    try {
      const [version, method] = await exchange([5, 2, 0, 2], exactly(2))
      if (version !== 5) throw proxyError(failed)
      if (method === 2) {
        if (credentials === undefined) {
          if (asked >= MAX_ASKS) throw proxyError(failed)
          // Closed before the app is asked: the proxy may drop it meanwhile, with nobody listening. It is made again.
          socket.destroy()
          credentials = await options.auth.ask(challengeOf(server, 'basic', ''))
          if (credentials === undefined) throw proxyError(failed)
          continue
        }
        const name = Buffer.from(credentials.username)
        const word = Buffer.from(credentials.password)
        if (name.length > 255 || word.length > 255) throw proxyError(failed)
        const [, status] = await exchange(Buffer.concat([Buffer.from([1, name.length]), name, Buffer.from([word.length]), word]), exactly(2))
        if (status !== 0) {
          options.auth.keep(undefined)
          credentials = undefined
          if (asked >= MAX_ASKS) throw proxyError(failed)
          socket.destroy()
          continue
        }
        options.auth.keep(credentials)
      } else if (method !== 0) throw proxyError(failed)
      const address = addressBytes(host)
      const name = Buffer.from(host)
      if (address === undefined && name.length > 255) throw proxyError(failed)
      const to = address === undefined ? [3, name.length, ...name] : [address.length === 4 ? 1 : 4, ...address]
      const reply = await exchange([5, 1, 0, ...to, port >> 8, port & 255], (got) => {
        if (got.length < 5) return undefined
        const length = got[3] === 1 ? 10 : got[3] === 4 ? 22 : 7 + got[4]!
        return got.length >= length ? length : undefined
      })
      // 4 is "host unreachable": the proxy answered, so Chromium tries no other.
      if (reply[1] !== 0) throw proxyError(reply[1] === 4 ? 'net::ERR_SOCKS_CONNECTION_HOST_UNREACHABLE' : failed)
      return socket
    } catch (error) {
      socket.destroy()
      throw error
    }
  }
}

/** SOCKS 4, which takes an IPv4 address and no name. */
async function connectSocks4 (server: ProxyServer, host: string, port: number, options: TunnelOptions): Promise<ProxySocket> {
  const failed = 'net::ERR_SOCKS_CONNECTION_FAILED'
  let address = addressBytes(host)
  if (address === undefined) {
    const found = await new Promise<string>((resolve, reject) => {
      options.layer.dns.lookup(host, { family: 4 }, (error, answer) => { if (error === null) resolve(answer); else reject(proxyError('net::ERR_NAME_NOT_RESOLVED', error)) })
    })
    address = addressBytes(found)
  }
  if (address?.length !== 4) throw proxyError(failed)
  const socket = await dialProxy(server, options.layer)
  try {
    const answered = read(socket, failed, exactly(8))
    socket.write(Buffer.from([4, 1, port >> 8, port & 255, ...address, 0]))
    if ((await answered)[1] !== 0x5a) throw proxyError(failed)
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  }
}

/** A socket that reaches `host:port` through `server`. */
export async function openTunnel (server: ProxyServer, host: string, port: number, options: TunnelOptions): Promise<ProxySocket> {
  if (server.scheme === 'socks5') return await connectSocks5(server, host, port, options)
  if (server.scheme === 'socks4') return await connectSocks4(server, host, port, options)
  return await connectHttp(server, `${host.includes(':') ? `[${host}]` : host}:${String(port)}`, options)
}
