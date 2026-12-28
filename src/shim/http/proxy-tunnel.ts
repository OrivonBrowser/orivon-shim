// The CONNECT tunnel of `https.Agent`'s `proxyEnv`, as Node 24.11.1's lib/https.js opens one (MIT, Copyright Joyent,
// Inc. and other Node contributors): the request's TLS runs over the socket the proxy answered 200 on, so it is the
// engine's handshake with the origin and the proxy only carries bytes. Nothing is ever sent straight out instead.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { INVALID_LINE_CONTENT } from './header-tokens.js'
import { createConnection as netConnection } from '../net/net.js'
import { createConnectFactory, kDial, type NetDialFn } from '../net/socket.js'
import { connectTls } from '../net/tls.js'
import { isIP } from '../net/isip.js'
import type { ConnectionOptions, OnCreate } from './agent.js'
import type { ProxyConfig } from './proxy.js'
import type { RequestSocket } from './client.js'

/** The longest answer a proxy may give before its blank line. */
const MAX_HEAD = 16 * 1024

interface ProxySocket {
  on (event: string, listener: (value: any) => void): unknown
  removeListener (event: string, listener: (value: any) => void): unknown
  write (chunk: string): unknown
  destroy (): unknown
  setTimeout (msecs: number, listener?: () => void): unknown
}

function tunnelError (message: string, statusCode?: number): Error {
  const error = codedError(Error, 'ERR_PROXY_TUNNEL', message)
  return statusCode === undefined ? error : Object.assign(error, { statusCode })
}

/** Dials the proxy, asks it for the origin, and answers `callback` with the TLS socket to the origin. */
export function openTunnel (config: ProxyConfig, options: ConnectionOptions, tls: Record<string, unknown>, keepAlive: boolean, callback: OnCreate): void {
  const host = String(options.host || 'localhost')
  const target = `${isIP(host) === 6 ? `[${host}]` : host}:${String(options.port || 443)}`
  const dial = options[kDial] as NetDialFn | undefined
  const connect = dial === undefined ? netConnection : createConnectFactory(dial)
  const proxy = (config.protocol === 'https:' ? connectTls({ ...config.proxyConnectionOptions }) : connect({ ...config.proxyConnectionOptions })) as unknown as ProxySocket

  let head = Buffer.alloc(0)
  let settled = false
  const fail = (error: Error): void => {
    if (settled) return
    settled = true
    proxy.destroy()
    callback(error)
  }
  const onEnd = (): void => { fail(tunnelError('Connection to establish proxy tunnel ended unexpectedly')) }
  const onData = (chunk: Uint8Array): void => {
    head = Buffer.concat([head, chunk])
    const end = head.indexOf('\r\n\r\n')
    if (end === -1) {
      if (head.length > MAX_HEAD) fail(tunnelError(`Proxy response headers for ${target} exceed ${MAX_HEAD} bytes`))
      return
    }
    const status = head.subarray(0, head.indexOf('\r\n')).toString('latin1')
    const code = Number(/^HTTP\/1\.[01] (\d{3})/.exec(status)?.[1])
    if (code !== 200) {
      fail(tunnelError(`Failed to establish tunnel to ${target} via ${config.href}: ${status}`, Number.isNaN(code) ? undefined : code))
      return
    }
    settled = true
    if (timeout !== 0) { proxy.setTimeout(0); proxy.removeListener('timeout', onTimeout) }
    proxy.removeListener('data', onData)
    proxy.removeListener('end', onEnd)
    try {
      callback(null, connectTls({ ...tls, socket: proxy as never }) as unknown as RequestSocket)
    } catch (error) {
      proxy.destroy()
      callback(error as Error)
    }
  }
  proxy.on('error', fail)
  proxy.on('end', onEnd)
  proxy.on('data', onData)
  // The request's own `timeout` ends a proxy that never answers.
  const timeout = Number((options as { timeout?: unknown }).timeout) || 0
  const onTimeout = (): void => {
    fail(Object.assign(tunnelError(`Connection to establish proxy tunnel timed out after ${String(timeout)}ms`), { proxyTunnelTimeout: timeout }))
  }
  if (timeout !== 0) proxy.setTimeout(timeout, onTimeout)

  // A space would end the target early on the request line.
  if (INVALID_LINE_CONTENT.test(target) || target.includes(' ')) { fail(codedError(TypeError, 'ERR_INVALID_CHAR', 'Invalid character in the message line')); return }
  const lines = [`CONNECT ${target} HTTP/1.1`]
  if (config.auth !== undefined) lines.push(`proxy-authorization: ${config.auth}`)
  if (keepAlive) lines.push('proxy-connection: keep-alive')
  lines.push(`host: ${target}`, '', '')
  proxy.write(lines.join('\r\n'))
}
