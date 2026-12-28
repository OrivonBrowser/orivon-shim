// What `setProxy` gave one session: the route its requests take (`proxy-route.ts`), and what `resolveProxy` answers.
// `direct` and `system` leave the ordinary route, which is Orivon's own, the person's proxy or tunnel included; a
// proxy, a PAC script or `auto_detect` sends the session's requests through it, over that route.

import { refuse } from './errors.js'
import { createProxyRoute, type ProxyRoute, type RouteEnv } from './proxy-route.js'
import { pacString, readProxyConfig, type ProxySettings } from './proxy-rules.js'

/** What the proxy switches are read from: `app.commandLine`. */
export interface SwitchLine {
  hasSwitch: (name: string) => boolean
  getSwitchValue: (name: string) => string
}

/**
 * The `setProxy` config Chromium's proxy switches ask for, in Chromium's order of precedence, or `undefined` where
 * they name none: every session starts on it, as in Electron, until `setProxy` gives that session another.
 */
export function switchedProxy (line: SwitchLine | undefined): { mode?: string, proxyRules?: string, pacScript?: string, proxyBypassRules?: string } | undefined {
  if (line === undefined || line.hasSwitch('no-proxy-server')) return undefined
  const proxyBypassRules = line.getSwitchValue('proxy-bypass-list')
  if (line.hasSwitch('proxy-auto-detect')) return { mode: 'auto_detect', proxyBypassRules }
  const pacScript = line.getSwitchValue('proxy-pac-url')
  if (pacScript !== '') return { mode: 'pac_script', pacScript, proxyBypassRules }
  const proxyRules = line.getSwitchValue('proxy-server')
  return proxyRules === '' ? undefined : { proxyRules, proxyBypassRules }
}

export interface SessionProxy {
  readonly route: () => ProxyRoute | undefined
  readonly set: (config: Parameters<typeof readProxyConfig>[0]) => Promise<void>
  /** Reads a PAC script or a detected one again. */
  readonly reload: () => Promise<void>
  readonly resolve: (url: unknown) => Promise<string>
}

/** Said once, as the first proxy is set. */
let said = false
const UNSEEN = 'session.setProxy: the requests of the shim go through this proxy. What the browser sends itself (what the page\'s own file names, ' +
  'stylesheet url() and fonts, navigations, workers) takes the ordinary route.'

/** `env`: what a proxy is reached with, or `undefined` in a realm that has none. `changed` is told of each new proxy. */
export function createSessionProxy (env: RouteEnv | undefined, changed: () => void): SessionProxy {
  let route: ProxyRoute | undefined
  let settings: ProxySettings | undefined

  const use = async (next: ProxySettings | undefined): Promise<void> => {
    route?.closeConnections()
    settings = next
    route = next === undefined ? undefined : createProxyRoute(next, env!)
    if (route === undefined) return
    changed()
    await route.ready
  }

  return {
    route: () => route,
    async set (config) {
      const next = readProxyConfig(config)
      if (next.mode === 'direct' || next.mode === 'system') {
        await use(undefined)
        return
      }
      if (env?.layer() === undefined) {
        throw refuse('session.setProxy', 'desktop-shell', 'session.setProxy cannot reach a proxy from this page: it has no Node layer to connect with.')
      }
      if (!said) {
        said = true
        console.warn(UNSEEN)
      }
      await use(next)
    },
    async reload () { await use(settings) },
    async resolve (url) {
      if (route === undefined) return 'DIRECT'
      let at: URL
      try { at = new URL(String(url)) } catch { return 'DIRECT' }
      return pacString(await route.proxiesFor(at))
    }
  }
}
