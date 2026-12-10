// An `orivon` global with every member the contract names, none of them meant to be called: enough for a module that
// reads the global as it loads (the Electron module does) to load. A call fails, naming the member.

import { vi } from 'vitest'

const NAMESPACES = ['app', 'net', 'fs', 'id', 'web', 'secrets', 'trust'] as const

function unused (path: string): unknown {
  return new Proxy(() => {}, {
    get: (_target, key) => (typeof key === 'string' && key !== 'then' ? unused(`${path}.${key}`) : undefined),
    apply: () => { throw new Error(`orivon.${path} is not used in this test`) }
  })
}

/** Stubs `globalThis.orivon` for the current test; `vi.unstubAllGlobals()` takes it away. */
export function installFakeOrivon (): void {
  const orivon: Record<string, unknown> = { version: 0 }
  for (const name of NAMESPACES) orivon[name] = unused(name)
  vi.stubGlobal('orivon', orivon)
}
