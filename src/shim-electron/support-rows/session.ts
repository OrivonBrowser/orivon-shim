// The support rows of `session`.

import { LISTEN, each, of, type SupportRow } from '../support-row.ts'

/** What every `session.webRequest` row says first: which requests a listener hears. */
const HOOKED = 'Once a listener is set, a request for another origin than the site\'s that a filter takes is shown to it: the pages\' `fetch` ' +
  'and `XMLHttpRequest` (under the browser\'s CORS rule, judged after `onHeadersReceived`), the elements that load an address (images, media, ' +
  'scripts, stylesheets, each with its own `resourceType`), and `net.fetch`, `session.fetch` and `net.request`. So are those of a view in it: its `about:blank` or `data:` page\'s. Those requests go through ' +
  'the shim\'s client, so they need the site\'s network permission for the host; an element whose host has none loads as the browser loads it, and fails where a redirect, a hook or the proxy of the session had sent it another way. ' +
  'An element is asked for once and a cancelled one never, where a script sets its address or writes or copies its markup, and where it is a ' +
  'script of the page\'s own file that the build holds. An image, stylesheet or medium in the page\'s own file is asked for by the browser as it ' +
  'reads the file: only `onBeforeRequest` hears it, and a cancelled one is taken off the page, already fetched. A frame of another site is ' +
  'loaded by the browser in its own origin: only `onBeforeRequest` hears it, and may cancel or redirect it. ' +
  'A request of a page for a scheme the app serves is shown around its handler: `fetch`, `XMLHttpRequest`, the elements the shim loads and ' +
  'a document the handler serves (`mainFrame`). ' +
  'A page\'s `new WebSocket` to an address a filter takes is shown too (`webSocket`): the socket is `CONNECTING` until the listeners have answered. ' +
  'Where only `onBeforeRequest`, `onResponseStarted`, `onCompleted` or `onErrorOccurred` take it, it is the browser\'s own socket, which needs no more ' +
  'permission than before and whose events carry no headers. Where `onBeforeSendHeaders`, `onSendHeaders` or `onHeadersReceived` does, the shim\'s ' +
  'client carries it, under the site\'s network permission for the host; a host without it keeps the browser\'s socket, the header listeners ' +
  'are not called for it and one warning a host says which permission would let them. A socket the client carries differs so: `permessage-deflate` is not offered, `Sec-WebSocket-Key` is not among the ' +
  'headers shown, `Connection`, `Upgrade` and the `Sec-WebSocket-*` headers leave as the handshake sets them whatever a listener gives back, a ' +
  '`statusLine` given back changes no more than what later events show, and it sends the session\'s cookies, not the browser\'s. A Worker\'s ' +
  'WebSocket is not shown, and main\'s global `WebSocket`, which is the tab page\'s, is, where Electron\'s is not. ' +
  'Never shown: one to the site\'s own origin that no handler answers, a navigation of the web and a stylesheet\'s `url()`. The filter\'s `urls`, `excludeUrls` and ' +
  '`types` apply; the details are Electron\'s, without `frame` and `ip`.'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The app\'s sessions, each with its own cookies and hooks'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('session')('different', 'defaultSession fromPartition', 'Each partition is a session of its own, as in Electron: its own cookie store, ' +
    '`webRequest` hooks, user agent, `fetch`, permission handlers and downloads, and in a window in it its own `localStorage`, `sessionStorage`, ' +
    '`indexedDB` and `caches`, under a prefix on every name; the same name answers the same session, and `\'\'` answers `defaultSession`. The ' +
    'persistent session of the first window, which is the tab, keeps the plain names, and `defaultSession` shares them where they are another\'s; once ' +
    'there is more than the default session, which one has them is written down and holds from one start to the next, whatever order the windows are made in. A ' +
    '`persist:` partition is back at the next start and any other starts empty. Cookies the site itself sets, service workers, files in the ' +
    'origin private file system and a `<webview>` of another site are not split by session. A frame of a window\'s page of the same ' +
    'origin shares its storage and cookies from the frame\'s `load` (a script of it that runs as it is parsed sees the plain names), and a worker ' +
    'sees the plain names. Once the app has a partition, the tab\'s session lists, ' +
    'reads and clears its own names alone; a `localStorage` or `sessionStorage` object the page took before then still lists the others\' prefixed ' +
    'keys, and `Storage.prototype` methods other than `clear` called on the replacing object throw. The `cache` option is not read.', 'own cookies, hooks and page storage', { level: 'partial', limit: 'Partitions do not separate the site\'s own cookies, service workers, private files or another site\'s `<webview>`.', fix: 'browser' }),
  ...of('session')('different', 'fromPath', 'Answers the persistent session of the folder the absolute path names, the same one for the same ' +
    'folder, with its own cookies, hooks and page storage; an empty or relative path throws as in Electron. The folder is in the app\'s private ' +
    'files and holds the cookies; the page storage is kept under a prefix, as a partition\'s is.', 'a session of its own for each path', { level: 'partial', limit: 'Partitions do not separate the site\'s own cookies, service workers, private files or another site\'s `<webview>`.', fix: 'browser' }),
  ...each('session')('different', 'getUserAgent setUserAgent', '`getUserAgent` answers the page\'s user agent until `setUserAgent` is given another, ' +
    'then that one; each session keeps its own. A request the shim sends in the session (its `fetch` to another origin, the page of a window in ' +
    'it without web security) carries the one `setUserAgent` was given; before it, and on every other request, the browser\'s own leaves. A view\'s ' +
    '`about:blank` or `data:` page in it is among those requests, to any origin but the one its `location` reads, and so is a page `orivon.json` ' +
    'lists when the view was made with `webSecurity: false`. The `setUserAgent` of a `webContents` goes before it on the requests of that page, and `app.userAgentFallback` after it where the app assigned one.', 'kept; sent by the shim\'s requests only', { level: 'partial', limit: 'Requests the browser sends itself keep the browser\'s user agent.', fix: 'browser' }),
  ...each('session')('different', 'fetch', 'Main\'s network in the session, as `net.fetch` is in the default session (see `net.fetch`).', 'main\'s network in this session; see net.fetch', { level: 'partial', limit: 'The request body is read whole before it leaves, and `cache`, `integrity` and `keepalive` are ignored.', fix: 'can' }),
  ...each('session')('different', 'resolveHost', 'As `net.resolveHost`.', 'the browser\'s resolver', { level: 'partial', limit: 'Only `A` and `AAAA` queries work, and the cache and source options are ignored.', fix: 'browser' }),
  ...each('session')('different', 'protocol', '`protocol` is the `protocol` module, whatever the session. `webRequest` is the app\'s ' +
    'hooks on its requests: their rows say what each member does.', 'see the member', { level: 'partial', limit: 'It is the one `protocol` module for every session: a scheme cannot be handled for one session only.', fix: 'can' }),
  ...each('session')('different', 'webRequest', '`protocol` is the `protocol` module, whatever the session. `webRequest` is the app\'s ' +
    'hooks on its requests: their rows say what each member does.', 'see the member'),
  ...each('session')('different', 'cookies', 'A store of the session\'s own: its rows say what each member does.', 'see the member'),
  ...each('session')('different', LISTEN, '`will-download` is the one event of a session that can arise in a tab, and it does: for a click on a ' +
    'download link of a page in the session (in a document or not), and for `downloadURL` of the session or of a `webContents`, while the session ' +
    'has a listener; with none, the browser keeps its own download. The `DownloadItem` has Electron\'s members and `updated` and `done`; ' +
    '`preventDefault` stops it. A save path is written with `fs` under a `.crdownload` name; with none, or one in `getPath(\'downloads\')`, the ' +
    'finished file is handed to the browser. A navigation the server answers as an attachment is the browser\'s, with no event.', 'will-download for download links and downloadURL', { events: ['will-download'], level: 'partial', limit: 'Only `will-download` fires, and a download a server starts on navigation fires nothing.', fix: 'browser' }),
  ...each('session')('different', 'downloadURL setDownloadPath getDownloadPath', 'As the `will-download` row says; `setDownloadPath` names the ' +
    'folder a download with no save path is written to. There is no save dialog: where a file of that name is there, the new one is ' +
    'written as `name (1).ext` and `getSavePath()` answers that. A path the app set is written over.', 'through will-download'),
  ...each('session')('different', 'setProxy', 'What the page\'s own file names is fetched by the browser on the person\'s own route, so the app\'s proxy does not ' +
    'hide it. A proxy, a PAC script or `auto_detect` sends the session\'s requests that the shim can send ' +
    'through it: `net.fetch`, `net.request`, `session.fetch`, its downloads, and every request to another origin of its pages (`fetch`, asynchronous ' +
    '`XMLHttpRequest`, the elements a script sets, `sendBeacon`, `WebSocket`). `proxyRules` and `proxyBypassRules` are read as Chromium reads ' +
    'them, `http`, `https`, `socks4`, `socks5` and `direct://` among them, loopback straight unless `<-loopback>`. It goes over Orivon\'s own route, ' +
    'so the person\'s proxy or tunnel stays underneath, and needs no permission of its own: the site\'s network permission covers the proxy\'s ' +
    'address, and the hosts behind it need none, since the browser never connects to them. A proxy that cannot be reached, or one the permission ' +
    'does not cover, fails the request with `net::ERR_PROXY_CONNECTION_FAILED`, after the next of the list was tried. Unlike ' +
    'Chromium on purpose, rules that ask for a proxy and give none to use, for every address or for one scheme, make `setProxy` reject and keep ' +
    'what the session had, since those requests would leave without one. Nothing the shim sees is ' +
    'sent around it: a page of another site in a frame or a `<webview>`, a synchronous `XMLHttpRequest`, one with a name and password, and an ' +
    '`EventSource` and a `WebTransport` are refused. A WebRTC connection (`RTCPeerConnection`) is the browser\'s own and does not take it. No name behind a proxy is looked up outside it, SOCKS4 excepted, which Chromium looks up too. A `WebSocket` under a PAC ' +
    'script takes its proxy as it connects, and one the script sends `DIRECT` is as with no proxy. What the browser sends itself takes the ordinary route: an image, a ' +
    'stylesheet or a script the page\'s own file names, a stylesheet\'s `url()` and fonts, a navigation and a form, a worker\'s and a service ' +
    'worker\'s requests, those of a document in a sandboxed frame, and a `fetch` or a `WebSocket` the page kept before the first proxy was set. A page of ' +
    'another site already shown where the proxy takes its address is taken down as `setProxy` resolves (`did-fail-load`, ' +
    '`net::ERR_PROXY_CONNECTION_FAILED`). One the bypass rules send straight stays, and is taken down when it is heard to have moved where ' +
    'the proxy takes it, by when the first request of that move has left the ordinary way. Node\'s `http`, `https`, `net` and main\'s global `fetch` do not use it, as in Electron, and the site\'s own files ' +
    'never do. `direct`, `system` and an empty configuration leave the ordinary route. A PAC script reaches nothing of the page: the shim runs it ' +
    'itself, reading the part of JavaScript such scripts are written in (no classes, ' +
    'destructuring, spread, getters or generators). It sees `127.0.0.1` as `myIpAddress()`, and one that cannot be had or fails (something not read, a run that does ' +
    'not end) fails the request. `auto_detect` asks `http://wpad/wpad.dat`, and with no answer takes the ordinary route.', 'the shim\'s requests go through it; the browser\'s own do not', { level: 'security', limit: 'The browser\'s own requests (the page\'s files, images, navigations, workers, WebRTC) do not use the proxy, and some kinds of request are refused behind it.', fix: 'browser' }),
  ...each('session')('different', 'forceReloadProxyConfig', 'Closes the connections of the proxy and reads a PAC script again.', 'reads the PAC script again'),
  ...each('session')('different', 'cookies.get cookies.set cookies.remove cookies.flushStore', 'A store of the session\'s own, never the person\'s ' +
    'browser cookies: in the default session and a `persist:` partition a cookie with an expiry is kept in the app\'s private files and is back at ' +
    'the next start (a window\'s first script already reads it in `document.cookie`), one without lasts until the page closes, and in another partition every cookie lasts the run; `changed` fires. The app\'s own ' +
    'pages read and write it through `document.cookie`, `httpOnly` cookies hidden, and every request the shim sends in the session (its `fetch` and ' +
    'the page of a window in it without web security) carries it and keeps the `Set-Cookie` of the answers. In the tab\'s session the browser\'s ' +
    'own cookies of the site are read beside it and written with it, and a cookie taken out of the store is taken out of them; a request to the ' +
    'site\'s own origin, an image, a script and a frame are the browser\'s and carry only those. A page shown of another site keeps its own. ' +
    'Without the app\'s private files, a cookie with an expiry lasts only until the page closes.', 'its own store; document.cookie and the shim\'s requests', { level: 'partial', limit: 'The cookies are the app\'s own store: the browser\'s requests to other sites do not carry them, and images, scripts and frames carry only the site\'s own.', fix: 'browser' }),
  ...each('session')('different', 'clearStorageData', 'Clears the session\'s cookies and the browser storage of its pages, by `storages`: ' +
    '`cookies`, `localstorage`, `indexdb`, `cachestorage`, `serviceworkers` and `filesystem` (the last two the tab\'s), all of them with none ' +
    'named; `shadercache`, `websql` and `quotas` name nothing here. With `origin`, the cookies of its host, and the storage only for the site\'s ' +
    'own origin. Where the tab is in another session than the default one, clearing the default session leaves the storage it shares with the tab. ' +
    'The cookies and storage of a shown page of another site are the browser\'s and are kept: a clearing that covers them warns once a page has been shown.', 'clears the session\'s cookies and storage', { level: 'partial', limit: 'Cookies and storage of another site shown in the app, and the browser\'s HTTP cache, are not cleared.', fix: 'browser' }),
  ...each('session')('different', 'clearData', 'Clears what `dataTypes` lists, or everything: `cookies`, `localStorage`, `indexedDB`, ' +
    '`serviceWorkers` (with `caches`) and `fileSystems`, of the session\'s storage as `clearStorageData` does; the HTTP `cache` is the browser\'s. ' +
    'With `origins`, the cookies of each origin\'s host and of the domains over it (Electron takes the whole registrable domain), and the storage ' +
    'where the site\'s own origin is one; with `excludeOrigins`, every other. Both together throw, as in Electron. The cookies and storage of a ' +
    'shown page of another site are kept, with the same warning as `clearStorageData`.', 'clears the session\'s data', { level: 'partial', limit: 'Cookies and storage of another site shown in the app, and the browser\'s HTTP cache, are not cleared.', fix: 'browser' }),
  ...each('session')('different', 'clearCache clearAuthCache clearHostResolverCache clearCodeCaches', 'Resolve: the shim keeps no answer, name or ' +
    'code of its own to drop but a proxy\'s password, which `clearAuthCache` forgets, and the browser\'s caches of the site, which is the app itself, are not a page\'s to drop.', 'resolves; the browser owns its caches', { level: 'partial', limit: 'Clears nothing but a proxy\'s password: the browser\'s caches stay.', fix: 'browser' }),
  ...each('session')('different', 'closeAllConnections', 'Closes the connections the shim\'s client holds open in the session, those of its `fetch` and ' +
    'of the pages in it whose requests that client sends, failing each request still in flight as aborted (`net::ERR_ABORTED`), and resolves once ' +
    'they are closed. A request the browser sends itself is no connection of the session\'s, and is left as it is.', 'closes the shim\'s connections in this session', { level: 'partial', limit: 'Connections the browser opened itself stay open.', fix: 'browser' }),
  ...each('session')('different', 'setPermissionRequestHandler setPermissionCheckHandler', 'The app\'s handler is asked before the browser by the ' +
    'pages of the session, for `getUserMedia` (`media`), `getDisplayMedia` (`display-capture`), notifications, geolocation, MIDI, full screen and ' +
    '`permissions.query`: a no refuses with `NotAllowedError`, and a yes goes on to the browser, which asks the person as ever. The handler cannot ' +
    'grant what the person did not.', 'can refuse; the person still grants', { level: 'partial', limit: 'The handler can refuse but cannot grant: the browser still asks the person, and only some permissions reach it.', fix: 'rule' }),
  ...each('session')('different', 'webRequest.onBeforeRequest', `${HOOKED} \`cancel\` fails the request as one the browser blocked, and \`redirectURL\` ` +
    'sends it to that http or https address instead, with its method and body; a WebSocket\'s `redirectURL` is ignored, as in Electron.', 'other origins and WebSockets; cancel applies', { level: 'partial', limit: 'Not every request is seen: requests to the site\'s own files, navigations and what the browser loads by itself are partly or wholly missed, and `frame` and `ip` are absent.', fix: 'browser' }),
  ...each('session')('different', 'webRequest.onBeforeSendHeaders', `${HOOKED} The request leaves with the \`requestHeaders\` given back, the ` +
    'session\'s `Cookie` among them, and `cancel` fails it. Names are shown as HTTP/1.1 writes them (`User-Agent`) and read back in any case. The ' +
    'browser\'s own headers (`Origin`, `Referer`, `Sec-Fetch-*`) are not among them unless the listener adds them, except a WebSocket\'s `Origin`.', 'other origins and WebSockets; headers, cancel', { level: 'partial', limit: 'Not every request is seen: requests to the site\'s own files, navigations and what the browser loads by itself are partly or wholly missed, and `frame` and `ip` are absent.', fix: 'browser' }),
  ...each('session')('different', 'webRequest.onSendHeaders', `${HOOKED} It sees the headers as they leave.`, 'other origins and WebSockets', { level: 'partial', limit: 'Not every request is seen: requests to the site\'s own files, navigations and what the browser loads by itself are partly or wholly missed, and `frame` and `ip` are absent.', fix: 'browser' }),
  ...each('session')('different', 'webRequest.onHeadersReceived', `${HOOKED} The answer carries the \`responseHeaders\` given back from then on, ` +
    'so a `Set-Cookie` taken out is not kept in the session, and `statusLine` beside them sets its status; `cancel` fails the request. Names are ' +
    'shown in lower case, as Chromium shows an answer that came over HTTP/2, and read back in any case.', 'other origins and WebSockets; headers, cancel', { level: 'partial', limit: 'Not every request is seen: requests to the site\'s own files, navigations and what the browser loads by itself are partly or wholly missed, and `frame` and `ip` are absent.', fix: 'browser' }),
  ...each('session')('different', 'webRequest.onResponseStarted', HOOKED, 'other origins and WebSockets', { level: 'partial', limit: 'Not every request is seen: requests to the site\'s own files, navigations and what the browser loads by itself are partly or wholly missed, and `frame` and `ip` are absent.', fix: 'browser' }),
  ...each('session')('different', 'webRequest.onBeforeRedirect', `${HOOKED} A \`redirectURL\` of \`onBeforeRequest\` is one too, a 307 Internal ` +
    'Redirect.', 'called for other origins only', { level: 'partial', limit: 'Not every request is seen: requests to the site\'s own files, navigations and what the browser loads by itself are partly or wholly missed, and `frame` and `ip` are absent.', fix: 'browser' }),
  ...each('session')('different', 'webRequest.onCompleted', `${HOOKED} It is called once the body has been read whole; for a scheme the app serves, as the answer is handed over. For a WebSocket it is called as the socket opens, with \`error\` \`net::ERR_WS_UPGRADE\` as Electron gives it.`, 'other origins and WebSockets', { level: 'partial', limit: 'Not every request is seen: requests to the site\'s own files, navigations and what the browser loads by itself are partly or wholly missed, and `frame` and `ip` are absent.', fix: 'browser' }),
  ...each('session')('different', 'webRequest.onErrorOccurred', `${HOOKED} \`error\` is Chromium's name for why: \`net::ERR_BLOCKED_BY_CLIENT\` ` +
    'for a request a hook cancelled, `net::ERR_ACCESS_DENIED` for a host the site was not granted. A WebSocket that fails for another reason, ' +
    'a host not granted included, says `net::ERR_FAILED`.', 'other origins and WebSockets', { level: 'partial', limit: 'Not every request is seen: requests to the site\'s own files, navigations and what the browser loads by itself are partly or wholly missed, and `frame` and `ip` are absent.', fix: 'browser' }),
  ...each('session')('inert', 'setDevicePermissionHandler setDisplayMediaRequestHandler', 'The handler is never called: permissions are the ones the person granted the site.', 'never called: ' +
    'the person grants permissions', { limit: 'The handler is never called: the person decides what the site may use.', fix: 'rule' }),
  ...each('session')('inert', 'setBluetoothPairingHandler setUSBProtectedClassesHandler', 'The handler is never called: permissions are the ones the person granted the site.', 'never called: ' +
    'the person grants permissions', { limit: 'The handler is never called: the browser pairs and protects devices itself.', fix: 'browser' }),
  ...each('session')('inert', 'setCertificateVerifyProc', 'The proc is never called, for the browser\'s requests or the shim\'s: a certificate is checked ' +
    'against the trusted roots and no more, so an app that pins one is not protected by it. A console message says so.', 'never called: certificates are not pinned', { level: 'security', limit: 'The function is never called, so an app that pins a certificate is not protected by it.', fix: 'browser' }),
  ...each('session')('inert', 'setSpellCheckerLanguages', 'Do nothing: spell ' +
    'checking and storage are the browser\'s.', 'does nothing', { limit: 'The app cannot choose or read the spell checker\'s languages.', fix: 'browser' }),
  ...each('session')('inert', 'flushStorageData preconnect', 'Do nothing: spell ' +
    'checking and storage are the browser\'s.', 'does nothing', { limit: 'Does nothing: the app cannot force storage to disk or open a connection early.', fix: 'browser' }),
  ...each('session')('inert', 'getSpellCheckerLanguages', 'Answers an empty list.', 'always empty', { returns: [], limit: 'The app cannot choose or read the spell checker\'s languages.', fix: 'browser' }),
  ...each('session')('works', 'isPersistent', '', ''),
  ...each('session')('different', 'getStoragePath storagePath', 'The folder of the session in the app\'s private files, or `null` for one kept ' +
    'in memory.', 'a folder of the private files'),
  ...each('session')('different', 'clearSharedDictionaryCache clearSharedDictionaryCacheForIsolationKey', 'Resolve: there is no dictionary of the app\'s to clear.', 'resolves; nothing to clear', { level: 'partial', limit: 'Clears nothing and answers zero or empty: the browser tells a page nothing of its caches.', fix: 'browser' }),
  ...each('session')('different', 'getCacheSize getSharedDictionaryInfo getSharedDictionaryUsageInfo', 'Answer `0` and empty lists: what the browser keeps is not told to a page.', 'answers empty', { level: 'partial', limit: 'Clears nothing and answers zero or empty: the browser tells a page nothing of its caches.', fix: 'browser' }),
  ...each('session')('different', 'resolveProxy', 'Answers the list the session\'s proxy gives the address, as Chromium writes it (`PROXY host:port; ' +
    'SOCKS5 host:port`), and `DIRECT` with none: a page does not know the route Orivon takes.', 'the session\'s own proxy, else DIRECT', { level: 'partial', limit: 'Answers `DIRECT` unless the app set a proxy itself: the person\'s own route is not told.', fix: 'browser' }),
  ...each('session')('works', 'getBlobData', 'Rejects as Electron does for an unknown identifier: no request body of the app\'s is a blob here.', 'always rejects', { level: 'partial', limit: 'Rejects for every identifier: the data of an upload cannot be read back.', fix: 'unknown' }),
  ...each('session')('different', 'extensions getExtension getAllExtensions removeExtension', 'Answer for the extensions `loadExtension` loaded into the app\'s own pages.', 'extensions run in the app\'s own pages only'),
  ...each('session')('partial', 'loadExtension', 'Loads an extension of the app\'s ' +
    'own files into the app\'s own pages, with Electron\'s manifest checks and messages. Content scripts run at their `run_at` in a scope of ' +
    'their own, but the page\'s `window` is the same object, so what one writes there the page reads; a frame takes them once it has loaded. ' +
    'The background runs in a hidden frame with `chrome.runtime`, `storage.local`, `tabs` and `scripting`; module service workers, module ' +
    'scripts and `import()` run. Each session keeps an extension\'s storage in its own folder, the default session\'s in `userData`. A version 2 extension\'s `chrome.webRequest` hears the requests the app\'s `webRequest` hears, and a version ' +
    '3 service worker\'s hears none, as in Electron. A `<webview>` of another site takes no content script, a `devtools_page` waits for ' +
    'developer tools, which are the browser\'s, and `chrome.webRequest` does not hear the loads of elements.', 'extensions run in the app\'s own pages only', { limit: 'Content scripts share the page\'s `window`, and `<webview>` pages of other sites, `devtools_page` and some `chrome.webRequest` loads are not served.', fix: 'browser' }),
  ...each('session')('partial', 'registerPreloadScript', 'A `frame` script runs in every window and view page of the session before the window\'s own ' +
    'preload, in the order registered. A file the build listed runs as its bundle. Any other is read from the app\'s own files as each page ' +
    'loads and runs as CommonJS, with `require` of `electron` and, out of the sandbox, of Node\'s modules; a page whose own policy leaves ' +
    '`\'unsafe-eval\'` out runs none of it, and a missing file is reported in the page\'s console in Electron\'s words. A `service-worker` script is refused: the browser loads a worker\'s script itself and ' +
    'it never passes through the shim, and the shim starts no worker for a scheme the app serves with `allowServiceWorkers`.', 'an unlisted file is evaluated; no service-worker scripts', { limit: 'A `service-worker` script is refused, and a file the build did not list does not run on a page whose policy forbids `eval`.', fix: 'browser' }),
  ...each('session')('different', 'unregisterPreloadScript getPreloadScripts setPreloads getPreloads', 'As Electron\'s, over the session\'s list; ' +
    '`setPreloads` replaces the `frame` scripts, and takes a path as `registerPreloadScript` does.', 'the session\'s preload list'),
  ...each('session')('different', 'addWordToSpellCheckerDictionary removeWordFromSpellCheckerDictionary listWordsInSpellCheckerDictionary', 'The words of a persistent session are kept in the app\'s private files and listed back after a restart; a session kept in memory takes ' +
    'none, as in Electron. The browser\'s spell checker learns none of them.', 'kept; the browser learns no word', { level: 'partial', limit: 'The words are only kept: the browser\'s spell checker still marks them.', fix: 'browser' }),
  ...each('session')('different', 'isSpellCheckerEnabled setSpellCheckerEnabled spellCheckerEnabled', 'Keep and answer what was set, `true` at ' +
    'first. The browser checks spelling whatever it is.', 'kept; the browser checks spelling', { level: 'partial', limit: 'Only remembered: spell checking cannot be turned on or off.', fix: 'browser' }),
  ...each('session')('different', 'availableSpellCheckerLanguages', 'Reads an empty list: a page cannot list the browser\'s languages.', 'always empty', { level: 'partial', limit: 'Always an empty list.', fix: 'browser' }),
  ...each('session')('different', 'setSpellCheckerDictionaryDownloadURL setCodeCachePath', 'Check the address or the absolute path as Electron does ' +
    'and do nothing: the browser owns its dictionaries and its code cache.', 'does nothing', { level: 'partial', limit: 'Does nothing: the browser owns its dictionaries and its code cache.', fix: 'browser' }),
  ...each('session')('inert', 'allowNTLMCredentialsForDomains', 'Does nothing: sign-in to a server is the browser\'s, for its own requests and ' +
    'the shim\'s.', 'does nothing: the browser\'s', { limit: 'Does nothing: sign-in to a server is the browser\'s.', fix: 'browser' }),
  ...each('session')('inert', 'setSSLConfig', 'Does nothing: the TLS versions and ciphers are not narrowed, for the browser\'s requests or the ' +
    'shim\'s. A console message says so.', 'does nothing: TLS stays as it is', { level: 'security', limit: 'The TLS versions and ciphers cannot be narrowed.', fix: 'browser' }),
  ...each('session')('different', 'enableNetworkEmulation', 'Hold for `net`, the session\'s `fetch`, and `fetch`, ' +
    '`XMLHttpRequest` and new `WebSocket`s of its pages: `offline` fails them, `latency` delays them, the throughputs pace their bodies (a ' +
    '`WebSocket`\'s and an `XMLHttpRequest`\'s answer are not paced). Node\'s `http` and `navigator.onLine` do not change, as in Electron. ' +
    'What the browser loads by itself (images, scripts, styles, frames) is not held back.', 'not what the browser loads by itself', { level: 'partial', limit: 'What the browser loads itself (images, scripts, styles, frames) is not slowed or cut off.', fix: 'browser' }),
  ...each('session')('different', 'disableNetworkEmulation', 'Hold for `net`, the session\'s `fetch`, and `fetch`, ' +
    '`XMLHttpRequest` and new `WebSocket`s of its pages: `offline` fails them, `latency` delays them, the throughputs pace their bodies (a ' +
    '`WebSocket`\'s and an `XMLHttpRequest`\'s answer are not paced). Node\'s `http` and `navigator.onLine` do not change, as in Electron. ' +
    'What the browser loads by itself (images, scripts, styles, frames) is not held back.', 'not what the browser loads by itself'),
  ...each('session')('different', 'createInterruptedDownload', 'As Electron\'s: `will-download` fires with an `interrupted` item (no `webContents`) ' +
    'whose `resume()` sends `Range` and `If-Range` and writes onto the file at `path`; an answer of 200, a shorter file or no `eTag` or ' +
    '`lastModified` starts it again. The request is the page\'s or the session\'s, not the browser\'s download, and the file is the app\'s own: ' +
    'it is not handed to the person\'s downloads.', 'resumes into the app\'s own file'),
  ...each('session')('different', 'netLog', 'A `netLog` of the session, as the module\'s; its rows say what it records.', 'see netLog'),
  ...each('session')('different', 'serviceWorkers serviceWorkers.getAllRunning serviceWorkers.getInfoFromVersionID serviceWorkers.getFromVersionID ' +
    'serviceWorkers.getWorkerFromVersionID serviceWorkers.startWorkerForScope', 'The service workers of the site, read off `navigator.serviceWorker`, ' +
    'the same for every session. A worker counts as running from when it is seen until it is redundant, whether or not the browser has stopped it ' +
    'for idleness, and its version id is this run\'s; one registered before the app first reads `serviceWorkers` is listed a moment after. A ' +
    '`ServiceWorkerMain` has `scope`, `scriptURL`, `versionId`, `isDestroyed`, `startTask`, `send` and `ipc`: `send` and `ipc` talk to a ' +
    'preload script of the worker, which a tab runs none of, and `startTask` keeps no worker alive (the browser wakes it for the next event).', 'the site\'s service workers; idle ones count as running', { level: 'partial', limit: 'A worker cannot be sent messages or kept alive, and one the browser has stopped for idleness still reads as running.', fix: 'browser' }),
  ...each('session')('partial', 'serviceWorkers.on', '`registration-completed` fires as a page\'s `register` resolves and ' +
    '`running-status-changed` as a worker appears (`starting`, `running`) or turns redundant (`stopping`, `stopped`). `console-message` never ' +
    'fires: the browser shows a page nothing a worker logs.', 'no console-message', { limit: '`console-message` never fires.', fix: 'browser' })
]
