// The proxy of one session: which proxies an address takes, and the requests the shim's client sends through them.
//
// A session has one where `setProxy` named a proxy, a PAC script or automatic detection that found one. Each request
// is then sent through the proxies `proxyRules` or the script name for its address, one after another while a proxy
// cannot be reached, as Chromium goes through a list; one the bypass rules send straight goes the ordinary way, and so
// does a request for the site's own files. Connections are kept for each proxy and target, and a password a proxy
// accepted is kept for the session. Nothing here falls back to the ordinary route when a proxy fails.

import { dialProxy, fallsBack, basicHeader, basicRealm, openTunnel, proxyError, type Credentials, type ProxyAuth, type ProxyChallenge, type ProxyLayer } from './proxy-connect.js'
import { dataText, pacFinder, WPAD, type FindProxy, type PacDeps } from './proxy-pac.js'
import { addressBytes, DIRECT, isImplicitlyBypassed, proxiesByRules, type ProxyServer, type ProxySettings } from './proxy-rules.js'

/** The realm's Node layer a proxied request is made of. */
export interface RouteLayer extends ProxyLayer {
  readonly http: { Agent: new (options?: any) => any, request: (options: any, listener: (answer: any) => void) => any }
  readonly https: { Agent: new (options?: any) => any, request: (options: any, listener: (answer: any) => void) => any }
}

/** Asks the app for the name and password a proxy wants. */
export type AskLogin = (challenge: ProxyChallenge, url: string) => Promise<Credentials | undefined>

export interface RouteEnv {
  /** Read at each request. `undefined` in a page with no Node layer, which has no proxy. */
  readonly layer: () => RouteLayer | undefined
  /** The site's origin: its own files take no proxy. */
  readonly home: () => string | undefined
  readonly userAgent: () => string
  readonly login: AskLogin
}

/** The answer of a request, as far as a `407` is read off it. */
export interface ProxiedAnswer {
  readonly status: number
  readonly raw: readonly string[]
  readonly body: { destroy: () => unknown }
}

/** Sends one request with `headers`, `override` laid over the options of the realm's `request`. */
export type Send<Answer> = (headers: ReadonlyMap<string, string>, override?: Record<string, unknown>) => Promise<Answer>

export interface ProxyRoute {
  /** `false` where the address is certain to go the ordinary way. */
  readonly applies: (url: URL) => boolean
  /** The proxies of `url`, in order. Rejects where a PAC script cannot be had or run. */
  readonly proxiesFor: (url: URL) => Promise<readonly ProxyServer[]>
  /** Sends `url`'s request through its proxies, or straight where they say so; `ask` is who is asked for a password instead of the session's. */
  readonly through: <Answer extends ProxiedAnswer> (url: URL, headers: ReadonlyMap<string, string>, send: Send<Answer>, signal: AbortSignal, ask?: AskLogin) => Promise<Answer>
  /** The options that send a WebSocket's handshake to `url` over a connection tunnelled through its proxy; `undefined` straight. */
  readonly tunnelled: (url: URL) => Record<string, unknown> | undefined
  /** Resolves once automatic detection has been asked. */
  readonly ready: Promise<void>
  readonly forgetPasswords: () => void
  /** Closes the connections kept, and drops those being made. */
  readonly closeConnections: () => void
}

type Kind = 'forward' | 'tunnel' | 'tls'
const ASK = 'orivonProxyAsk'
const URL_OF = 'orivonProxyUrl'
const WPAD_TIMEOUT_MS = 4000

const keyOf = (server: ProxyServer): string => `${server.scheme}://${server.host}:${String(server.port)}`

/** The text at an `http` or `https` address, asked for straight, a redirect followed. */
async function fetchText (layer: RouteLayer, address: string, timeout: number, redirects = 5): Promise<string> {
  const url = new URL(address)
  const client = url.protocol === 'https:' ? layer.https : layer.http
  return await new Promise((resolve, reject) => {
    const request = client.request({ protocol: url.protocol, hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port === '' ? undefined : Number(url.port), path: `${url.pathname}${url.search}`, agent: false }, (answer: any) => {
      const location = answer.headers?.location as string | undefined
      if (answer.statusCode >= 300 && answer.statusCode < 400 && location !== undefined && redirects > 0) {
        answer.destroy()
        const next = new URL(location, url)
        // A script asked for securely is not fetched in the clear: whoever is on the way would write it.
        if (url.protocol === 'https:' && next.protocol !== 'https:') { reject(new Error('the proxy script was sent to an address that is not secure')); return }
        resolve(fetchText(layer, next.href, timeout, redirects - 1))
        return
      }
      if (answer.statusCode !== 200) {
        answer.destroy()
        reject(new Error(`the proxy script answered ${String(answer.statusCode)}`))
        return
      }
      const chunks: Uint8Array[] = []
      answer.on('data', (chunk: Uint8Array) => chunks.push(chunk))
      answer.on('end', () => { void new Blob(chunks as BlobPart[]).text().then(resolve) })
      answer.on('error', reject)
    })
    request.setTimeout?.(timeout, () => { request.destroy(new Error('the proxy script did not answer')) })
    request.on('error', reject)
    request.end()
  })
}

export function createProxyRoute (settings: ProxySettings, env: RouteEnv): ProxyRoute {
  const layer = (): RouteLayer => {
    const found = env.layer()
    if (found === undefined) throw proxyError('net::ERR_PROXY_CONNECTION_FAILED')
    return found
  }
  const scripted = settings.mode === 'pac_script' || settings.mode === 'auto_detect'
  /** Automatic detection that found nothing: the ordinary route from then on. */
  let nothing = false
  const pacDeps: PacDeps = {
    lookup: async (host) => await new Promise((resolve) => { layer().dns.lookup(host, { family: 4 }, (error, address) => { resolve(error === null ? address : null) }) }),
    fetch: async (url) => await fetchText(layer(), url, 30_000)
  }
  let finder: Promise<FindProxy> | undefined
  const find = async (): Promise<FindProxy> => {
    finder ??= (async () => {
      const address = settings.mode === 'auto_detect' ? WPAD : settings.pacScript
      const script = address.startsWith('data:') ? dataText(address) : await (settings.mode === 'auto_detect' ? fetchText(layer(), address, WPAD_TIMEOUT_MS) : pacDeps.fetch(address))
      return pacFinder(script, pacDeps)
    })()
    // A script that could not be had is asked for again at the next request.
    finder.catch(() => { finder = undefined })
    return await finder
  }
  const ready = settings.mode === 'auto_detect' ? find().then(() => {}, () => { nothing = true }) : Promise.resolve()

  const straight = (url: URL): boolean =>
    !['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || url.origin === env.home() || (scripted ? isImplicitlyBypassed(url) : settings.bypasses(url))

  const applies = (url: URL): boolean =>
    !straight(url) && !nothing && (scripted || proxiesByRules(settings.rules, url).some((server) => server.scheme !== 'direct'))

  const proxiesFor = async (url: URL): Promise<readonly ProxyServer[]> => {
    if (straight(url)) return [DIRECT]
    if (!scripted) return proxiesByRules(settings.rules, url)
    await ready
    if (nothing) return [DIRECT]
    try {
      return await (await find())(url)
    } catch (error) {
      throw proxyError('net::ERR_PROXY_CONNECTION_FAILED', error)
    }
  }

  const passwords = new Map<string, Credentials>()
  const asking = new Map<string, Promise<Credentials | undefined>>()
  const authOf = (server: ProxyServer, url: string, ask: AskLogin): ProxyAuth => {
    const key = keyOf(server)
    return {
      known: () => passwords.get(key),
      // Requests that meet the same proxy at once ask the app once.
      ask: async (challenge) => {
        let waiting = asking.get(key)
        if (waiting === undefined) {
          waiting = ask(challenge, url).finally(() => asking.delete(key))
          asking.set(key, waiting)
        }
        return await waiting
      },
      keep: (given) => { if (given === undefined) passwords.delete(key); else passwords.set(key, given) }
    }
  }

  let agents = new Map<string, any>()
  let generation = 0
  const agentFor = (server: ProxyServer, kind: Kind): any => {
    const key = `${kind}|${keyOf(server)}`
    let agent = agents.get(key)
    if (agent !== undefined) return agent
    const { http, https } = layer()
    agent = new (kind === 'tls' ? https : http).Agent({ keepAlive: true })
    agent.createConnection = (options: Record<string, any>, callback: (error: unknown, socket?: unknown) => void): void => {
      const made = generation
      const host = String(options.host ?? options.hostname)
      const port = Number(options.port)
      void (async () => {
        if (kind === 'forward') return await dialProxy(server, layer())
        const socket = await openTunnel(server, host, port, { layer: layer(), userAgent: env.userAgent(), auth: authOf(server, String(options[URL_OF]), (options[ASK] as AskLogin | undefined) ?? env.login) })
        if (kind === 'tunnel') return socket
        return layer().tls.connect({ socket, host, servername: addressBytes(host) === undefined ? host : '' })
      })().then((socket: any) => {
        if (made !== generation) {
          socket.destroy()
          callback(Object.assign(new Error('net::ERR_ABORTED'), { netError: 'net::ERR_ABORTED' }))
          return
        }
        // A connection lost before the request is on it is that request's error, not the page's.
        socket.on('error', () => {})
        callback(null, socket)
      }, (error: unknown) => { callback(error) })
    }
    agents.set(key, agent)
    return agent
  }

  /** A request to an `http` address through an HTTP proxy: the address written whole, and a `407` answered. */
  async function forward<Answer extends ProxiedAnswer> (server: ProxyServer, url: URL, headers: ReadonlyMap<string, string>, send: Send<Answer>, auth: ProxyAuth, signal: AbortSignal): Promise<Answer> {
    let given = auth.known()
    for (let asked = 0; ; asked++) {
      const sent = new Map(headers)
      sent.set('host', url.host)
      if (given !== undefined) sent.set('proxy-authorization', basicHeader(given))
      const answer = await send(sent, { agent: agentFor(server, 'forward'), path: `${url.protocol}//${url.host}${url.pathname}${url.search}` })
      if (answer.status !== 407) {
        if (given !== undefined) auth.keep(given)
        return answer
      }
      const realm = basicRealm(answer.raw.filter((_, at) => at % 2 === 1 && answer.raw[at - 1]?.toLowerCase() === 'proxy-authenticate'))
      auth.keep(undefined)
      if (asked >= 3) return answer
      given = await auth.ask({ isProxy: true, scheme: 'basic', host: server.host, port: server.port, realm })
      // Given no name, the request ends at what the proxy answered.
      if (given === undefined) return answer
      answer.body.destroy()
      if (signal.aborted) throw signal.reason
    }
  }

  return {
    applies,
    proxiesFor,
    ready,
    async through<Answer extends ProxiedAnswer> (url: URL, headers: ReadonlyMap<string, string>, send: Send<Answer>, signal: AbortSignal, ask: AskLogin = env.login): Promise<Answer> {
      const servers = await proxiesFor(url)
      for (let at = 0; ; at++) {
        const server = servers[at]!
        try {
          if (server.scheme === 'direct') return await send(headers)
          if (url.protocol === 'http:' && (server.scheme === 'http' || server.scheme === 'https')) return await forward(server, url, headers, send, authOf(server, url.href, ask), signal)
          return await send(headers, { agent: agentFor(server, url.protocol === 'https:' ? 'tls' : 'tunnel'), [ASK]: ask, [URL_OF]: url.href })
        } catch (error) {
          if (signal.aborted || at + 1 >= servers.length || !fallsBack(error)) throw error
        }
      }
    },
    tunnelled (url) {
      if (!applies(url)) return undefined
      const made = generation
      const agent = new (url.protocol === 'wss:' ? layer().https : layer().http).Agent()
      agent.createConnection = (options: Record<string, any>, callback: (error: unknown, socket?: unknown) => void): void => {
        const host = String(options.host ?? options.hostname)
        const port = Number(options.port)
        void (async () => {
          const servers = await proxiesFor(url)
          for (let at = 0; ; at++) {
            const server = servers[at]!
            try {
              const secure = url.protocol === 'wss:'
              const name = addressBytes(host) === undefined ? host : ''
              if (server.scheme === 'direct') return secure ? layer().tls.connect({ host, port, servername: name }) : layer().net.connect({ host, port })
              const socket = await openTunnel(server, host, port, { layer: layer(), userAgent: env.userAgent(), auth: authOf(server, url.href, env.login) })
              return secure ? layer().tls.connect({ socket, host, servername: name }) : socket
            } catch (error) {
              if (at + 1 >= servers.length || !fallsBack(error)) throw error
            }
          }
        })().then((socket: any) => {
          if (made !== generation) socket.destroy()
          socket.on('error', () => {})
          callback(null, socket)
        }, (error: unknown) => { callback(error) })
      }
      return { agent }
    },
    forgetPasswords () { passwords.clear() },
    closeConnections () {
      generation++
      for (const agent of agents.values()) agent.destroy()
      agents = new Map()
    }
  }
}
