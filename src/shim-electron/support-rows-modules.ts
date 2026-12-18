// The support rows of the modules beside the app, its windows and IPC: the dialogs, the desktop shell, the clipboard,
// the session and its schemes, the menus and the tray, the theme, the screen, `webFrame`, and the system's own. Part of
// `SUPPORT_ROWS` (`support-rows.ts`), which says what a row is for.
//
// This file imports only `support-row.ts`, by its `.ts` name: the script that writes `support.json` loads it with no bundler.

import { LISTEN, each, of, type SupportRow } from './support-row.ts'

/** What the members of `shell` that act on the desktop say: the note, then the report line. */
const DESKTOP_THROWS = ['Throw an error that names the function: each acts on the desktop or on the person\'s files, which a tab does not reach.',
  'throws: a tab does not reach the desktop'] as const

const DESKTOP_ROWS: readonly SupportRow[] = [
  ...of('dialog')('partial', 'showOpenDialog',
    'Opens Orivon\'s picker, and needs a click or a key press just before. The paths it answers are stand-ins (`/orivon/picked/...`) that the ' +
    'asynchronous `fs` calls read and write. The synchronous ones throw `ENOSYS`, apart from `existsSync`, which says `true` for the picked path ' +
    'and `false` for any other, and `readlinkSync` of the picked path, which answers `EINVAL`, as Node does for a file, or `ENOENT` once the ' +
    'pick is gone, and `symlinkSync` on a picked path, which is `EPERM`, since a pick holds no links. `filters`, `defaultPath`, `title`, `buttonLabel` and `message` are not applied.',
    'opens Orivon\'s picker; needs a click just before'),
  ...of('dialog')('partial', 'showSaveDialog',
    'Opens the browser\'s save dialog, with the last part of `defaultPath` as the name and `filters` as file types, and answers a stand-in path ' +
    'that the asynchronous `fs` calls write. The file exists, empty, as soon as the person chooses it.',
    'opens the browser\'s save dialog; needs a click'),
  ...of('dialog')('throws', 'showOpenDialogSync showSaveDialogSync showMessageBoxSync', 'Throw an error that names the function: a page cannot wait ' +
    'on a person. Use the promise forms.', 'throws: a page cannot wait on a person'),
  ...of('dialog')('rejects', 'showMessageBox showCertificateTrustDialog', 'Reject with an error that names the function: there is no system message ' +
    'box. Ask in the page.', 'rejects: there is no system message box'),
  ...of('dialog')('throws', 'showErrorBox', 'Throws an error that names it: there is no system message box. Show the error in the page.', 'throws: ' +
    'there is no system message box'),
  ...of('shell', 'both')('partial', 'openExternal',
    'Opens a web address in a new tab, and asks the person before handing any other address (`mailto:`, `magnet:`) to another program. The ' +
    'promise resolves either way, and `options` is ignored.',
    'opens a new tab; options are ignored'),
  ...of('shell', 'both')('throws', 'openPath showItemInFolder', ...DESKTOP_THROWS),
  ...of('shell', 'both')('different', 'trashItem',
    'Deletes the file, or the folder with what it holds, for good: a Web3site\'s files have no trash, so nothing can be restored. It reaches the ' +
    'site\'s own files only: a path with nothing there, a path outside them, one the person picked and the site\'s own folder reject.',
    'deletes for good: the site\'s files have no trash'),
  ...of('shell', 'both')('throws', 'beep readShortcutLink writeShortcutLink', ...DESKTOP_THROWS),
  ...of('clipboard', 'both')('partial', 'writeText', 'Works after a click, on a page that has the focus. A refused copy is a warning in the console, ' +
    'never an error.', 'copies only after a click'),
  ...of('clipboard', 'both')('different', 'readText', 'Answers the text being pasted while a paste is in progress, and `\'\'` at any other time. A ' +
    'page cannot read the clipboard on its own.', 'answers text only during a paste'),
  ...of('clipboard', 'both')('throws', 'read write has clear readHTML writeHTML readImage writeImage readRTF writeRTF readBuffer writeBuffer ' +
    'availableFormats', 'Throw an error that names the function: the clipboard is reached as plain text only, through `writeText` and `readText`.',
    'throws: the clipboard is plain text only'),
  ...of('safeStorage')('different', 'isAsyncEncryptionAvailable encryptStringAsync decryptStringAsync',
    'Need the `secrets` permission. The key is the browser\'s, made for your site alone: what the desktop app encrypted cannot be decrypted here, nor the reverse.',
    'the key is the browser\'s, made for this site alone', { level: 'security', permission: 'secrets' }),
  ...of('safeStorage')('inert', 'isEncryptionAvailable', 'Always answers `false`, though the `Async` forms work.',
    'always false; use the Async forms', { returns: false }),
  ...of('safeStorage')('throws', 'encryptString decryptString getSelectedStorageBackend setUsePlainTextEncryption', 'Throw an error that names the ' +
    'function: a page cannot reach the key without waiting, and has no backend to choose. Use the `Async` forms.', 'throws: use the Async forms'),
  ...of('desktopCapturer')('different', 'getSources',
    'Needs the `media` permission with `screen`. Opens Orivon\'s picker and answers with the one source the person chose, never a list. Video only.',
    'opens Orivon\'s picker; answers one source', { permission: 'media.screen' }),
  ...of('powerSaveBlocker')('partial', 'start stop isStarted',
    'Keeps the screen on while the page is visible. `prevent-app-suspension` does the same, so the screen stays on where Electron would let it turn off.',
    'keeps the screen on while the page is visible')
]

/** What every `session.webRequest` row says first: which requests a listener hears. */
const HOOKED = 'Called for each request the shim sends in the session: its `fetch` (`net.fetch` for the default session) to another origin than ' +
  'the site\'s, and the `fetch` and asynchronous `XMLHttpRequest` to another origin of a window in it opened with `webSecurity: false`. So are those ' +
  'of a view in it: its `about:blank` or `data:` page, to any origin but the one its `location` reads, whatever its `webSecurity`, and a page ' +
  '`orivon.json` lists when the view was made with `webSecurity: false`. A hook sees each as an `xhr` request of the page\'s `webContents`. Never for ' +
  'one the browser sends itself: one to the site\'s own origin, a page\'s `fetch` under web security, an image, a script, a frame, as a view\'s ' +
  'written page loads with its own tags. The filter\'s `urls`, `excludeUrls` and `types` apply; the details are Electron\'s, without `frame` and `ip`.'

const SESSION_ROWS: readonly SupportRow[] = [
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
  ...of('protocol')('inert', 'handle', 'Does nothing: Orivon serves the site\'s own files. The handler is kept and never called, so the scheme is ' +
    'not served and a request to it fails.', 'does nothing: {0}:// is not served'),
  ...of('protocol')('inert', 'registerSchemesAsPrivileged unhandle', 'Do nothing: Orivon serves the site\'s own files, and no scheme of the app\'s.',
    'does nothing: a scheme of the app\'s is not served'),
  ...of('protocol')('different', 'isProtocolHandled', 'Answers whether `handle` was given the scheme, though nothing serves it.', 'true for a scheme ' +
    'given to handle; nothing serves it'),
  ...of('protocol')('throws', 'registerFileProtocol registerBufferProtocol registerStringProtocol registerHttpProtocol registerStreamProtocol ' +
    'interceptFileProtocol interceptBufferProtocol interceptStringProtocol interceptHttpProtocol interceptStreamProtocol',
    'Throw an error that names the function: a page cannot serve or intercept a scheme.', 'throws: a page cannot serve a scheme'),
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

const SHELL_ROWS: readonly SupportRow[] = [
  ...of('Menu')('different', 'buildFromTemplate setApplicationMenu getApplicationMenu',
    'A menu is built and never shown. It keeps its structure, so an app reads `items` and their submenus back and sets `enabled` and `checked` on ' +
    'them. `getApplicationMenu` answers the menu that was set, and `null` before.',
    'built and never shown'),
  ...of('Menu')('inert', 'sendActionToFirstResponder', 'Does nothing.', 'does nothing'),
  ...each('Menu')('works', 'items append insert getMenuItemById', '', ''),
  ...each('Menu')('inert', 'popup closePopup', 'Do nothing: no menu is shown.', 'does nothing: no menu is shown'),
  ...each('Menu')('partial', LISTEN, 'A listener is kept and never called: `menu-will-show` and `menu-will-close` never fire.',
    'kept and never called', { events: [] }),
  ...each('MenuItem')('different', 'label enabled checked visible type submenu click',
    'Kept as given, with `enabled`, `visible` and `checked` to set, as are `id`, `role`, `accelerator` and the rest of the template. No menu is ' +
    'shown, so nothing calls `click`; a `role` does nothing and gives the item no label or submenu of its own.',
    'kept; nothing calls click'),
  ...each('Tray')('partial', LISTEN, 'A listener is kept and never called: there is no icon to click.', 'kept and never called', { events: [] }),
  ...each('Tray')('inert', 'setImage setPressedImage setToolTip setTitle setContextMenu popUpContextMenu closeContextMenu displayBalloon ' +
    'removeBalloon focus destroy setIgnoreDoubleClickEvents',
    'Do nothing: a tab has no tray icon.', 'does nothing: a tab has no tray icon'),
  ...each('Tray')('inert', 'isDestroyed getIgnoreDoubleClickEvents', 'Answer `false`.', 'always false', { returns: false }),
  ...each('Tray')('inert', 'getTitle', 'Answers `\'\'`.', 'always empty', { returns: '' }),
  ...each('Tray')('inert', 'getGUID', 'Answers `null`.', 'always null', { returns: null }),
  ...each('Tray')('inert', 'getBounds', 'Answers an empty rectangle.', 'always an empty rectangle', { returns: { x: 0, y: 0, width: 0, height: 0 } }),
  ...of('nativeTheme')('different', 'shouldUseDarkColors shouldUseDarkColorsForSystemIntegratedUI themeSource',
    '`shouldUseDarkColors` follows the person\'s colour scheme (`prefers-color-scheme`) while `themeSource` is `system`. `themeSource` is kept and ' +
    'decides it otherwise; it does not change what the page\'s own media queries match. In the page of a hidden window, `nativeTheme` is the ' +
    'tab\'s, and reads the tab\'s media queries.',
    'follows the person\'s colour scheme'),
  ...of('nativeTheme')('different', 'shouldUseHighContrastColors shouldUseInvertedColorScheme inForcedColorsMode prefersReducedTransparency',
    'Each reads its own media query of the tab\'s page, from the page of a hidden window too: `prefers-contrast`, `inverted-colors`, ' +
    '`forced-colors` and `prefers-reduced-transparency`.', 'reads the matching media query'),
  ...of('nativeTheme')('inert', 'shouldDifferentiateWithoutColor', 'Reads `false`.', 'always false', { returns: false }),
  ...of('nativeTheme')('partial', LISTEN, '`updated` fires when one of the answers changes. No other event exists.', 'updated fires when an answer ' +
    'changes', { events: ['updated'] }),
  ...of('screen')('different', 'getPrimaryDisplay getAllDisplays getDisplayMatching getDisplayNearestPoint',
    'Answer one display, the one the tab is on, read from the page\'s `screen`: its size, work area, scale factor and rotation. A page sees no other ' +
    'display. In the page of a hidden window, `screen` is the tab\'s.',
    'answers the one display the tab is on'),
  ...of('screen')('different', 'getCursorScreenPoint', 'Answers where the pointer last moved over the tab\'s page, from the page of a hidden ' +
    'window too, and `{ x: 0, y: 0 }` before it has.',
    'the pointer\'s last place over the page'),
  ...of('screen')('partial', LISTEN, 'A listener is kept and never called: a page is not told when a display is added, removed or changed.', 'kept ' +
    'and never called', { events: [] }),
  ...of('screen')('throws', 'dipToScreenPoint screenToDipPoint dipToScreenRect screenToDipRect', 'Throw an error that names the function.', 'throws by name'),
  ...of('webFrame', 'renderer')('different', 'setZoomFactor getZoomFactor setZoomLevel getZoomLevel', 'Set and read a CSS zoom of the page, apart ' +
    'from the zoom the person set for the tab. A level is the factor 1.2 raised to it, as in Electron. In the page of a hidden window, `webFrame` ' +
    'is the tab\'s, and zooms the tab\'s page.', 'a CSS zoom of the page'),
  ...of('webFrame', 'renderer')('different', 'executeJavaScript executeJavaScriptInIsolatedWorld insertCSS removeInsertedCSS',
    '`executeJavaScript` runs the code with the page\'s own `eval`, and `executeJavaScriptInIsolatedWorld` runs its scripts the same way whatever the ' +
    'world id: there is one world. `insertCSS` adds a `style` element to the page and answers the key that removes it. In the page of a hidden ' +
    'window, `webFrame` is the tab\'s: the code runs in the tab\'s page, and the style is added there.',
    'runs in the page\'s one world'),
  ...of('webFrame', 'renderer')('inert', 'setVisualZoomLevelLimits', 'Does nothing: pinch zoom is the browser\'s.', 'does nothing'),
  ...of('webFrame', 'renderer')('throws', 'setSpellCheckProvider getResourceUsage clearCache', 'Throw an error that names the function.', 'throws by name')
]

const SYSTEM_ROWS: readonly SupportRow[] = [
  ...of('powerMonitor')('partial', LISTEN, 'A listener is kept and never called: a page is not told when the computer sleeps, wakes, locks or changes ' +
    'its power source.', 'kept and never called', { events: [] }),
  ...of('powerMonitor')('inert', 'isOnBatteryPower', 'Answers `false`.', 'always false', { returns: false }),
  ...of('powerMonitor')('inert', 'getSystemIdleTime', 'Answers `0`.', 'always 0', { returns: 0 }),
  ...of('powerMonitor')('inert', 'getSystemIdleState', 'Answers `active`.', 'always active', { returns: 'active' }),
  ...of('powerMonitor')('inert', 'getCurrentThermalState', 'Answers `unknown`.', 'always unknown', { returns: 'unknown' }),
  ...of('crashReporter', 'both')('inert', 'start addExtraParameter removeExtraParameter setUploadToServer', 'Do nothing: a tab has no crash reporter, ' +
    'and nothing is uploaded.', 'does nothing: there is no crash reporter'),
  ...of('crashReporter', 'both')('inert', 'getUploadToServer', 'Answers `false`.', 'always false', { returns: false }),
  ...of('crashReporter', 'both')('inert', 'getLastCrashReport', 'Answers `null`.', 'always null', { returns: null }),
  ...of('crashReporter', 'both')('inert', 'getUploadedReports', 'Answers an empty list.', 'always empty', { returns: [] }),
  ...of('crashReporter', 'both')('inert', 'getParameters', 'Answers an empty object.', 'always empty', { returns: {} }),
  ...of('autoUpdater')('partial', LISTEN, 'A listener is kept and never called: no update event fires.', 'kept and never called', { events: [] }),
  ...of('autoUpdater')('inert', 'setFeedURL checkForUpdates quitAndInstall', 'Do nothing: the app does not update itself here, and no update event ' +
    'fires.', 'does nothing: the app does not update itself'),
  ...of('autoUpdater')('inert', 'getFeedURL', 'Answers `\'\'`.', 'always empty', { returns: '' }),
  ...of('nativeImage', 'both')('throws', 'createEmpty createFromPath createFromBuffer createFromDataURL createFromBitmap createFromNamedImage',
    'Throw an error that names the function: there is no native image here. Use the page\'s own images.', 'throws: use the page\'s own images'),
  ...of('nativeImage', 'both')('rejects', 'createThumbnailFromPath', 'Rejects with an error that names it.', 'rejects by name'),
  ...of('utilityProcess')('different', 'fork', 'Runs the file in a Worker of the page, with Node\'s modules and `process.parentPort`; messages and ports pass both ways. ' +
    'The file is one listed under `electron.processes` in `orivon.json`: another path throws an error that says so.', 'runs a listed file in a Worker of the page')
]

/** The rows of this file, in the order `support.json` lists them. */
export const MODULE_ROWS: readonly SupportRow[] = [...DESKTOP_ROWS, ...SESSION_ROWS, ...SHELL_ROWS, ...SYSTEM_ROWS]
