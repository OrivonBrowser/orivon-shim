// `protocol`: Orivon serves the site's own files, so a scheme an app registers here is never served. The app's set-up
// calls are kept all the same: `registerSchemesAsPrivileged` does nothing, `handle` keeps the handler and never calls
// it, and `isProtocolHandled` answers from what `handle` was given, as an app that registers a scheme once checks it.
// A request to such a scheme fails as it does in any web page. Any other member throws by name when called.

import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

export interface ElectronProtocol {
  registerSchemesAsPrivileged: (schemes?: readonly unknown[]) => void
  handle: (scheme: string, handler: unknown) => void
  unhandle: (scheme: string) => void
  isProtocolHandled: (scheme: string) => boolean
}

export function createProtocol (): ElectronProtocol {
  const handlers = new Map<string, unknown>()
  const known: ElectronProtocol = {
    registerSchemesAsPrivileged: () => {},
    handle: (scheme, handler) => { handlers.set(String(scheme), handler) },
    unhandle: (scheme) => { handlers.delete(String(scheme)) },
    isProtocolHandled: (scheme) => handlers.has(String(scheme))
  }
  return refusingProxy(known, (member) => notConsidered(`protocol.${member}`), REFUSED_MEMBERS.protocol ?? [])
}
