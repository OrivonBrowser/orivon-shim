// `net`: requests are the page's own. `net.fetch` is the page's `fetch`, so the browser's rules apply to it (CORS, its
// own cookies and cache) and no session or proxy of the app's does. A `file:` address of the app's own files is asked
// of the site, which serves them. `isOnline()` and `online` read the browser's own answer. Any other member throws by
// name when called.

import { refuse } from './errors.js'
import { rewriteAppFileUrl } from './file-urls.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

export interface ElectronNet {
  fetch: (input: unknown, ...rest: any[]) => Promise<unknown>
  isOnline: () => boolean
  readonly online: boolean
}

/** The realm, as much of it as is read. */
export interface NetRealm {
  readonly fetch?: (...args: any[]) => Promise<unknown>
  readonly navigator?: { readonly onLine?: boolean }
}

export function createNet (realm: NetRealm): ElectronNet {
  /** Online unless the browser says otherwise: a realm with no answer is taken to be online, as Electron's default is. */
  const online = (): boolean => realm.navigator?.onLine !== false
  const known: ElectronNet = {
    fetch: async (input, ...rest) => {
      if (typeof realm.fetch !== 'function') throw refuse('net.fetch', 'invalid-usage', 'this realm has no fetch to ask with.')
      const address = typeof input === 'string' ? input : input instanceof URL ? input.href : undefined
      const own = address === undefined ? undefined : rewriteAppFileUrl(address)
      return await realm.fetch(own === undefined || own === address ? input : own, ...rest)
    },
    isOnline: online,
    get online () { return online() }
  }
  return refusingProxy(known, (member) => notConsidered(`net.${member}`))
}
