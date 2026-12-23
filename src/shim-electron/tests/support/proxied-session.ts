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
