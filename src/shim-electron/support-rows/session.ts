// The support rows of `session`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'

/** What every `session.webRequest` row says first: which requests a listener hears. */
const HOOKED = 'Called for each request the shim sends in the session: its `fetch` (`net.fetch` for the default session) to another origin than ' +
  'the site\'s, and the `fetch` and asynchronous `XMLHttpRequest` to another origin of a window in it opened with `webSecurity: false`. So are those ' +
  'of a view in it: its `about:blank` or `data:` page, to any origin but the one its `location` reads, whatever its `webSecurity`, and a page ' +
  '`orivon.json` lists when the view was made with `webSecurity: false`. A hook sees each as an `xhr` request of the page\'s `webContents`. Never for ' +
  'one the browser sends itself: one to the site\'s own origin, a page\'s `fetch` under web security, an image, a script, a frame, as a view\'s ' +
  'written page loads with its own tags. The filter\'s `urls`, `excludeUrls` and `types` apply; the details are Electron\'s, without `frame` and `ip`.'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The app\'s sessions, each with its own cookies and hooks'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('session')('partial', 'defaultSession fromPartition', 'Each partition is a session of its own, as in Electron, with its own cookie store, ' +
    '`webRequest` hooks, user agent, `clearStorageData` and `fetch`: the same name answers the same session, and `\'\'` answers `defaultSession`. ' +
    'A `persist:` partition keeps its cookies with an expiry in the app\'s private files, back at the next start, and any other keeps them for the ' +
    'run. What a page keeps in the browser (`localStorage`, `indexedDB`, `caches`) is the site\'s one storage, whatever the session of its window, ' +
    'and the `cache` option is not read.', 'own cookies, hooks, user agent; page storage is shared'),
  ...of('session')('different', 'fromPath', 'Answers `defaultSession` whatever path it is given.', 'answers defaultSession'),
  ...each('session')('different', 'getUserAgent setUserAgent', '`getUserAgent` answers the page\'s user agent until `setUserAgent` is given another, ' +
    'then that one; each session keeps its own. A request the shim sends in the session (its `fetch` to another origin, the page of a window in ' +
    'it without web security) carries the one `setUserAgent` was given; before it, and on every other request, the browser\'s own leaves. A view\'s ' +
    '`about:blank` or `data:` page in it is among those requests, to any origin but the one its `location` reads, and so is a page `orivon.json` ' +
    'lists when the view was made with `webSecurity: false`. The `setUserAgent` of a `webContents` is kept and read back, and no request carries it.',
    'kept; sent by the shim\'s requests only'),
  ...each('session')('partial', 'fetch', 'Main\'s network in the session, as `net.fetch` is in the default session: a request to another origin than ' +
    'the site\'s goes through the shim\'s `http` or `https` with this session\'s cookies, `webRequest` hooks and user agent, and one to the ' +
    'site\'s own origin is the page\'s own `fetch` (see `net.fetch`).', 'main\'s network in this session; see net.fetch'),
  ...each('session')('different', 'protocol cookies webRequest', '`protocol` is the `protocol` module, whatever the session. `cookies` is a store ' +
    'of the session\'s own and `webRequest` the app\'s hooks on the requests the shim sends in it: their rows say what each member does.',
    'see the member'),
  ...each('session')('partial', LISTEN, 'A listener is kept and never called: `will-download` and the session\'s other events do not fire in a tab.',
    'kept and never called', { events: [] }),
  ...each('session')('rejects', 'setProxy', 'Rejects with an error that names it: the route is Orivon\'s own setting. It never does nothing, so that ' +
    'nobody believes a proxy is in use when it is not.', 'the route is Orivon\'s own setting'),
  ...each('session')('partial', 'cookies.get cookies.set cookies.remove cookies.flushStore', 'A store of the session\'s own, never the person\'s ' +
    'browser cookies: in the default session and a `persist:` partition a cookie with an expiry is kept in the app\'s private files and is back at ' +
    'the next start, one without lasts until the page closes, and in another partition every cookie lasts the run; `changed` fires. What differs ' +
    'is who sends them: the session\'s `fetch` (`net.fetch` for the default session) and the page of a window in it opened with ' +
    '`webSecurity: false` (its `fetch` and `XMLHttpRequest`) carry the cookies that apply to an address of another origin, and keep the ' +
    '`Set-Cookie` of their answers. A request to the site\'s own origin, the `fetch` of a page that keeps web security, images, frames and ' +
    '`document.cookie` neither send them nor change the store. Without the app\'s private files, a cookie with an expiry lasts only until the page ' +
    'closes.', 'its own store; the shim\'s requests send it'),
  ...each('session')('partial', 'clearStorageData', 'Empties the session\'s own cookie store, the one `session.cookies` holds, where `storages` ' +
    'lists `cookies` or is left out; with `origin`, only the cookies of that origin\'s host. Every other storage is left as it is: `localstorage`, ' +
    '`indexdb`, `cachestorage`, `serviceworkers`, `filesystem`, `shadercache` and `websql` are the browser\'s storage of the site, which a page ' +
    'clears itself with `localStorage`, `indexedDB`, `caches` and `navigator.serviceWorker`.', 'clears the session\'s cookies; other storages are left'),
  ...each('session')('rejects', 'clearCache clearAuthCache clearHostResolverCache clearCodeCaches',
    'Reject with an error that names the function: the browser owns the site\'s caches. A page clears its own storage with `caches`, ' +
    '`localStorage` and `indexedDB`.',
    'rejects: the browser owns the cache'),
  ...each('session')('partial', 'closeAllConnections', 'Closes the connections the shim\'s client holds open in the session, those of its `fetch` and ' +
    'of the pages in it whose requests that client sends, failing each request still in flight as aborted (`net::ERR_ABORTED`), and resolves once ' +
    'they are closed. A request the browser sends itself is no connection of the session\'s, and is left as it is.',
    'closes the shim\'s connections in this session'),
  ...each('session')('partial', 'clearData', 'Clears what the session holds, its cookies, where `dataTypes` lists `cookies` or is left out: with ' +
    '`origins`, those of each origin\'s host and of the domains over it (Electron takes the whole registrable domain), and with `excludeOrigins` ' +
    'every other. `origins` and `excludeOrigins` together throw, as in Electron. Every other data type (`localStorage`, `indexedDB`, `cache`, ' +
    '`serviceWorkers` and the rest) is the browser\'s storage of the site, which the session does not hold, and is left as it is.',
    'clears the session\'s cookies; other storage is left'),
  ...each('session')('partial', 'webRequest.onBeforeRequest', `${HOOKED} \`cancel\` fails the request as one the browser blocked, and \`redirectURL\` ` +
    'sends it to that http or https address instead, with its method and body.', 'the shim\'s requests only; cancel, redirectURL apply'),
  ...each('session')('partial', 'webRequest.onBeforeSendHeaders', `${HOOKED} The request leaves with the \`requestHeaders\` given back, the ` +
    'session\'s `Cookie` among them, and `cancel` fails it. Names are shown as HTTP/1.1 writes them (`User-Agent`) and read back in any case. The ' +
    'browser\'s own headers (`Origin`, `Referer`, `Sec-Fetch-*`) are not among them unless the listener adds them.',
    'the shim\'s requests only; headers and cancel apply'),
  ...each('session')('partial', 'webRequest.onSendHeaders', `${HOOKED} It sees the headers as they leave.`, 'called for the shim\'s requests only'),
  ...each('session')('partial', 'webRequest.onHeadersReceived', `${HOOKED} The answer carries the \`responseHeaders\` given back from then on, ` +
    'so a `Set-Cookie` taken out is not kept in the session, and `statusLine` beside them sets its status; `cancel` fails the request. Names are ' +
    'shown in lower case, as Chromium shows an answer that came over HTTP/2, and read back in any case.',
    'the shim\'s requests only; headers, status, cancel apply'),
  ...each('session')('partial', 'webRequest.onResponseStarted', HOOKED, 'called for the shim\'s requests only'),
  ...each('session')('partial', 'webRequest.onBeforeRedirect', `${HOOKED} A \`redirectURL\` of \`onBeforeRequest\` is one too, a 307 Internal ` +
    'Redirect.', 'called for the shim\'s requests only'),
  ...each('session')('partial', 'webRequest.onCompleted', `${HOOKED} It is called once the body has been read whole.`,
    'called for the shim\'s requests only'),
  ...each('session')('partial', 'webRequest.onErrorOccurred', `${HOOKED} \`error\` is Chromium's name for why: \`net::ERR_BLOCKED_BY_CLIENT\` ` +
    'for a request a hook cancelled, `net::ERR_ACCESS_DENIED` for a host the site was not granted.', 'called for the shim\'s requests only'),
  ...each('session')('inert', 'setPermissionRequestHandler setPermissionCheckHandler setDevicePermissionHandler setDisplayMediaRequestHandler ' +
    'setBluetoothPairingHandler setCertificateVerifyProc setUSBProtectedClassesHandler',
    'The handler is never called: permissions are the ones the person granted the site, and the browser checks certificates itself.', 'never called: ' +
    'the person grants permissions'),
  ...each('session')('inert', 'setSpellCheckerLanguages setSpellCheckerEnabled setDownloadPath flushStorageData preconnect', 'Do nothing: spell ' +
    'checking, downloads and storage are the browser\'s.', 'does nothing'),
  ...each('session')('inert', 'getSpellCheckerLanguages', 'Answers an empty list.', 'always empty', { returns: [] }),
  ...each('session')('works', 'isPersistent', '', ''),
  ...each('session')('different', 'clearSharedDictionaryCache clearSharedDictionaryCacheForIsolationKey forceReloadProxyConfig', 'Resolve: there is no dictionary or proxy configuration of the app\'s to clear or read again.', 'resolves; nothing to clear'),
  ...each('session')('different', 'getCacheSize getSharedDictionaryInfo getSharedDictionaryUsageInfo listWordsInSpellCheckerDictionary', 'Answer `0` and empty lists: what the browser keeps is not told to a page.', 'answers empty'),
  ...each('session')('different', 'resolveProxy', 'Answers `DIRECT`: a page does not know the route its requests take.', 'always DIRECT'),
  ...each('session')('works', 'getBlobData', 'Rejects as Electron does for an unknown identifier: no request body of the app\'s is a blob here.', ''),
  ...each('session')('rejects', 'loadExtension', 'Rejects with an error that names it: the browser\'s extensions are the person\'s.', 'rejects: extensions are the person\'s')
]
