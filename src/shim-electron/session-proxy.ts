// What `setProxy` gave one session: the route its requests take (`proxy-route.ts`), and what `resolveProxy` answers.
// `direct` and `system` leave the ordinary route, which is Orivon's own, the person's proxy or tunnel included; a
// proxy, a PAC script or `auto_detect` sends the session's requests through it, over that route.

import { refuse } from './errors.js'
import { canEvaluate } from './proxy-pac.js'
import { createProxyRoute, type ProxyRoute, type RouteEnv } from './proxy-route.js'
import { pacString, readProxyConfig, type ProxySettings } from './proxy-rules.js'

export interface SessionProxy {
  readonly route: () => ProxyRoute | undefined
  readonly set: (config: Parameters<typeof readProxyConfig>[0]) => Promise<void>
  /** Reads a PAC script or a detected one again. */
  readonly reload: () => Promise<void>
  readonly resolve: (url: unknown) => Promise<string>
}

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
      if ((next.mode === 'pac_script' || next.mode === 'auto_detect') && !canEvaluate()) {
        throw refuse('session.setProxy', 'desktop-shell', 'session.setProxy cannot run a PAC script here: add \'unsafe-eval\' to script-src of the site\'s Content-Security-Policy.')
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
