// A proxy set on a session without a Node layer to reach it: what is refused by name of the proxy needs none. The route
// takes every address but this computer's and `site.test`'s own.

import { createProxyRoute, type ProxyRoute } from '../../proxy-route.js'
import { readProxyConfig } from '../../proxy-rules.js'

const PROXY = Symbol.for('orivon.electron.sessionProxy')

export function testProxy (bypass = ''): ProxyRoute {
  return createProxyRoute(readProxyConfig({ proxyRules: '127.0.0.1:9', proxyBypassRules: bypass }), {
    layer: () => undefined, home: () => 'http://site.test', userAgent: () => 'agent/1', login: async () => undefined
  })
}

export function proxyOn (session: unknown): void {
  const route = testProxy()
  Object.assign(session as object, { [PROXY]: { route: () => route } })
}

/** Gives the page of `global` the Node modules `setProxy` asks for; a proxy of fixed rules dials nothing until a request. */
export function nodeLayerFor (global: unknown): void {
  const realm = global as { __orivonElectron?: { runtime: { require: (name: string) => unknown } } }
  const require = realm.__orivonElectron?.runtime.require.bind(realm.__orivonElectron.runtime)
  const layered = (name: string): unknown => ['net', 'tls', 'dns', 'http', 'https', 'zlib'].includes(name) ? {} : require?.(name)
  if (realm.__orivonElectron === undefined) Object.assign(realm, { __orivonElectron: { runtime: { require: layered } } })
  else realm.__orivonElectron.runtime.require = layered
}
