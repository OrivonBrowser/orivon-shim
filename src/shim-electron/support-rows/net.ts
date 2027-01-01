// The support rows of `net`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Main\'s network, over the site\'s network permission'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('net')('different', 'fetch', 'Main\'s network: an address of a scheme the app serves goes to its handler, unless ' +
    '`bypassCustomProtocolHandlers`; a `file:` address is read from the app\'s files; a request to another origin than the site\'s goes through the ' +
    'shim\'s `http` or `https` with the session\'s cookies, `webRequest` listeners and user agent, over the site\'s network permission, with no ' +
    'cross-site rule. A redirect to another origin leaves the app\'s `Authorization` and `Cookie` headers behind (Electron keeps ' +
    '`Authorization`); the session\'s cookies for the new address go with it. A request with an `Origin` header is one of that origin\'s, as in Electron: ' +
    'the cookies go to another origin only with `credentials: \'include\'`. One to the site\'s own origin is the page\'s own `fetch`, under the browser\'s rules. A request body is read whole before it ' +
    'leaves, and the browser\'s cache, `integrity` and `keepalive` are not applied. In the page of a hidden window, `net` is the tab\'s.', 'main\'s network; the page\'s for its own origin', { level: 'partial', limit: 'The request body is read whole before it leaves, `cache`, `integrity` and `keepalive` are ignored, and a redirect to another origin drops `Authorization`.', fix: 'can' }),
  ...of('net')('works', 'isOnline online', 'Read `navigator.onLine` of the tab\'s page, from the page of a hidden window too.', ''),
  ...of('net')('different', 'request', 'Electron\'s `ClientRequest` and `IncomingMessage` over the shim\'s `http` client, in the request\'s ' +
    'session: its events in Electron\'s order, its redirect modes (a redirect to another origin leaves the app\'s `Authorization` and `Cookie` headers ' +
    'behind), `login` for basic authentication (asked for the address that answered, whose origin alone is sent the password) and for a proxy\'s ' +
    '(a `407` that no proxy of the session carried is `net::ERR_UNEXPECTED_PROXY_AUTH`), its cookies with `useSessionCookies`. The ' +
    'body is read whole before the request leaves, `chunkedEncoding` among it, and the browser\'s own headers (`Accept-Language`, ' +
    '`Sec-Fetch-*`) are not added. It needs the site\'s network permission for the host, a request to the site\'s own origin too.', 'the shim\'s client; the body is read whole first', { level: 'partial', limit: 'The request body is read whole before it leaves, so it cannot be streamed, and the browser\'s own headers such as `Accept-Language` are not added.', fix: 'can' }),
  ...of('net')('different', 'resolveHost', 'The browser\'s own name resolution through `dns.lookup`; `queryType` `A` and `AAAA` apply, and the ' +
    'cache and source options do not.', 'the browser\'s resolver', { level: 'partial', limit: 'Only `A` and `AAAA` queries work, and the cache and source options are ignored.', fix: 'browser' })
]
