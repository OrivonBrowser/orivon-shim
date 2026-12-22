// The support rows of `net`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Main\'s network, over the site\'s network permission'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('net')('partial', 'fetch', 'Main\'s network, as in Electron: a request to an http or https address of another origin than the site\'s ' +
    'goes through the shim\'s `http` or `https`, with the default session\'s cookies, its `webRequest` listeners and the user agent ' +
    '`setUserAgent` gave, if any. No cross-site rule applies, the host needs the site\'s network permission, the `Set-Cookie` of the answer is kept ' +
    'in the session, `credentials: \'omit\'` sends no cookie, and the person\'s own browser cookies never go. A request body is read whole before ' +
    'it leaves, and the browser\'s cache, `integrity` and `keepalive` are not applied. A request to the site\'s own origin is the page\'s own ' +
    '`fetch`, under the browser\'s rules, and a `file:` address of the app\'s own files is asked of the site. In the page of a hidden window, `net` ' +
    'is the tab\'s: a request leaves from the tab\'s page.',
    'main\'s network for other origins; the page\'s for its own'),
  ...of('net')('works', 'isOnline online', 'Read `navigator.onLine` of the tab\'s page, from the page of a hidden window too.', ''),
  ...of('net')('throws', 'request', 'Throws an error that names it. Use `net.fetch`, or the page\'s `fetch`.', 'throws: use net.fetch'),
  ...of('net')('rejects', 'resolveHost', 'Rejects with an error that names it.', 'rejects by name')
]
