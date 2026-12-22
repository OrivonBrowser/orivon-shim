// The `proxyEnv` option of `http.Agent` and `https.Agent`: which proxy a request goes through, read from the object
// as Node 24.11.1 reads it (lib/internal/http.js, MIT, Copyright Joyent, Inc. and other Node contributors). An HTTP
// request goes to the proxy with its path written in absolute form; an HTTPS request through a proxy needs a TLS
// handshake over an existing socket, which this shim cannot make yet, so it fails and never goes straight out.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { isIPv4 } from '../net/isip.js'

/** Where an agent keeps what `proxyEnv` said. */
export const kProxyConfig: unique symbol = Symbol('kProxyConfig')

export interface ProxyConfig {
  readonly href: string
  readonly protocol: string
  readonly auth: string | undefined
  readonly bypassList: readonly string[]
  readonly proxyConnectionOptions: { readonly host: string, readonly port: number }
}

function invalidConfig (url: string): Error {
  return codedError(Error, 'ERR_PROXY_INVALID_CONFIG', `Invalid proxy URL: ${url}`)
}

/** The proxy `env` names for requests of `protocol`, or null for none. */
export function parseProxyConfigFromEnv (env: Record<string, string | undefined>, protocol: string): ProxyConfig | null {
  if (protocol !== 'http:' && protocol !== 'https:') return null
  // Lower case takes precedence, the common convention.
  const proxyUrl = protocol === 'https:' ? (env.https_proxy || env.HTTPS_PROXY) : (env.http_proxy || env.HTTP_PROXY)
  if (!proxyUrl) return null
  if (proxyUrl.includes('\r') || proxyUrl.includes('\n')) throw invalidConfig(proxyUrl)
  if (!proxyUrl.startsWith('http://') && !proxyUrl.startsWith('https://')) return null
  let parsed: URL
  try {
    parsed = new URL(proxyUrl)
  } catch {
    throw invalidConfig(proxyUrl)
  }
  const { hostname, port, username, password } = parsed
  const noProxy = env.no_proxy || env.NO_PROXY
  return {
    href: proxyUrl,
    protocol: parsed.protocol,
    auth: username || password ? `Basic ${Buffer.from(`${decodeURIComponent(username)}:${decodeURIComponent(password)}`).toString('base64')}` : undefined,
    bypassList: noProxy ? noProxy.split(',').map((entry) => entry.trim().toLowerCase()) : [],
    proxyConnectionOptions: {
      host: hostname.startsWith('[') ? hostname.slice(1, -1) : hostname,
      port: port ? Number(port) : (parsed.protocol === 'https:' ? 443 : 80)
    }
  }
}

function ipToInt (ip: string): number {
  let result = 0
  for (const octet of ip.split('.')) result = (result << 8) + Number.parseInt(octet, 10)
  return result >>> 0
}

function bypasses (entry: string, host: string, hostWithPort: string): boolean {
  if (entry === '*' || entry === host || entry === hostWithPort) return true
  // As curl: a leading dot is stripped before matching suffixes.
  if (entry.startsWith('.') && host.endsWith(entry.slice(1))) return true
  if (entry.startsWith('*.') && host.endsWith(entry.slice(1))) return true
  if (entry.includes('-') && isIPv4(host)) {
    const [start, end] = entry.split('-').map((part) => part.trim())
    if (start && end && isIPv4(start) && isIPv4(end)) return ipToInt(host) >= ipToInt(start) && ipToInt(host) <= ipToInt(end)
  }
  return false
}

export function checkShouldUseProxy (config: ProxyConfig | null | undefined, options: { host?: unknown, port?: unknown, socketPath?: unknown }): boolean {
  if (!config || options.socketPath) return false
  const host = String(options.host || 'localhost').toLowerCase()
  const hostWithPort = options.port ? `${host}:${String(options.port)}` : host
  return !config.bypassList.some((entry) => bypasses(entry, host, hostWithPort))
}
