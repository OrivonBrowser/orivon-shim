// What each member of `electron` does in an Orivon tab, as data: one row per member an app is known to reach. The
// rows are the one source for what must agree: the layer that gives a member what its row says where no file built
// it (`inert.ts`), the `electron.*` modules of the package's `support.json`, and through that file the docs table
// and a build's support report.
//
// A member no row names follows one rule, `UNLISTED`, which `inert.ts` makes true and the `electron` module of the
// table states. An export no row names at all is listed in `support.json` under `missing.electron`.
//
// `@electron/remote/main` is a module of its own (`remote.ts`), so its rows are apart from `SUPPORT_ROWS`, in
// `REMOTE_MAIN_MODULE`, and `support.json` holds them under that name.
//
// The rows of the modules beside the app, its windows and IPC are in `support-rows-modules.ts`, and the shape of a row
// and the functions rows are written with in `support-row.ts`. The three import only one another, by their `.ts`
// names: the script that writes `support.json` loads them as they are, with no bundler.

import { LISTEN, each, of, type SupportRow } from './support-row.ts'
import { MODULE_ROWS } from './support-rows-modules.ts'

export { LEVEL_OF_BEHAVIOUR, levelOf } from './support-row.ts'
export type { SupportBehaviour, SupportLevel, SupportRow, SupportValue } from './support-row.ts'

/** What a member no row names does. Stated here once; the `electron` module of the table carries it to the docs. */
export const UNLISTED = 'A function of a module below that no row names throws an error naming it when it is called, ' +
  'or, where Electron\'s answers a promise, answers a promise that rejects with that error. Reading one is safe. ' +
  'A listener for an event no row lists is kept and never called.'

/** One line on what each export is here: the `about` of its module in `support.json`. `electron` is the exports themselves. */
export const MODULE_ABOUT: Readonly<Record<string, string>> = {
  electron: 'Every export name of Electron can be imported, from `electron`, `electron/main`, `electron/renderer`, ' +
    '`electron/common`, `electron/utility` or `@electron/remote`, which are one module here. ' + UNLISTED,
  app: 'The site\'s own details, its folders and the links it opens',
  BrowserWindow: 'The tab, and the hidden pages beside it',
  webContents: 'The page of a window or a view, as main reaches it',
  WebContentsView: 'A page in a frame of the tab',
  View: 'Holds views and lays them out',
  ipcMain: 'Shares the page with ipcRenderer',
  ipcRenderer: 'Shares the page with ipcMain',
  contextBridge: 'The preload\'s API',
  dialog: 'The file pickers',
  shell: 'Opening a link, and deleting a file of the site\'s own',
  globalShortcut: 'Keys that work in every program',
  clipboard: 'Text, copied after a click and read during a paste',
  safeStorage: 'Encryption with a key the browser keeps for the site',
  desktopCapturer: 'Sharing a screen, a window or a tab',
  powerSaveBlocker: 'Keeping the screen on',
  session: 'The app\'s sessions, each with its own cookies and hooks',
  protocol: 'Schemes of the desktop app',
  net: 'Main\'s network, over the site\'s network permission',
  Menu: 'A tab has no menu bar',
  MenuItem: 'An item of a menu that is never shown',
  Tray: 'A tab has no tray icon',
  nativeTheme: 'The person\'s colour scheme',
  screen: 'The display the tab is on',
  webFrame: 'The page\'s zoom, styles and scripts',
  powerMonitor: 'A page is not told about power',
  crashReporter: 'There is no crash reporter',
  autoUpdater: 'The app does not update itself',
  nativeImage: 'There is no native image',
  utilityProcess: 'A process of the app, run in a Worker of the page'
}

const EMITTER = 'emit listenerCount listeners eventNames prependListener prependOnceListener setMaxListeners getMaxListeners'
const ONE_REALM = 'Main and the page run in one realm here, so nothing crosses a process.'
const NO_WINDOW = 'the browser owns the tab\'s window'
const NAME_AND_VERSION = 'Answer before `ready`. `getVersion` is the version in the manifest. `getName` is `productName` or `name` of the app\'s ' +
  '`package.json`, else the name in the manifest, until `setName` gives another. In a page with no main, each throws an error that names it ' +
  'until `whenReady()` has resolved.'
const WINDOW_BOUNDS = 'Answer the page\'s inner size, at the browser window\'s place on the screen. A tab has no frame, so the content bounds and ' +
  'the content size are the same.'
const WINDOW_SHOW = '`show` makes nothing appear, the tab being on screen already; a window created with `show: false` turns visible and ' +
  'emits `show`. `focus` focuses the page as far as a browser lets a page take focus. `setBackgroundColor` paints the page until it runs, as ' +
  'the option does.'
const CONTENTS_CODE = '`executeJavaScript` runs the code in the page with the page\'s own `eval`, once it has stopped loading, and answers the value as ' +
  'that page made it, with no copy. In a window\'s page there is one world, so the code sees what the preload and the page defined. A view\'s ' +
  '`about:blank` or written page is a realm of its own, with no preload and no Node, so the code sees only what that page defined. `insertCSS` ' +
  'adds a `style` element to the page, and `removeInsertedCSS` removes it by the key `insertCSS` answered.'
const HISTORY_LIST = 'The tab\'s history is the browser\'s. A page reads the entries of its own site in it, through the Navigation API, and not the ones ' +
  'before and after the site.'
const CONTENTS_FOCUS = '`focus` focuses the page as far as a browser lets a page take focus. `reload` reloads the tab, which starts the app ' +
  'over, main included.'
const DEBUGGER = 'The DevTools protocol is the browser\'s, and a page has no client of it. `attach`, `detach` and `isAttached` keep whether the app ' +
  'holds the debugger; `attach` throws while it is attached, and `detach` fires with `target closed` when a view\'s page is closed. ' +
  '`sendCommand` carries out `Emulation.setDeviceMetricsOverride` on a view\'s page, laying it out at that `width` and `height` and nothing more: ' +
  '`deviceScaleFactor`, `mobile`, `screenWidth`, `screenHeight`, `positionX`, `positionY` and `screenOrientation` are not applied, so the page ' +
  'reads the tab\'s screen and pixel ratio. It also carries out `Emulation.clearDeviceMetricsOverride`; any other command, or either on a ' +
  'window\'s page, rejects with an error that names it.'
const VIEW_SHOWN = 'Added, through its parents, to the first window\'s `contentView`, with it and every view above it visible, a view is drawn over ' +
  'the tab\'s page at its bounds and takes the pointer, a later child over an earlier one; anywhere else, in a later window included, it is ' +
  'laid out at its bounds and never painted.'

const EXPORT_ROWS: readonly SupportRow[] = [
  ...of('')('partial', 'BrowserWindow',
    'The first window constructed is the tab: its size, frame and other options are not applied, but for `show`, `backgroundColor` and ' +
    '`webPreferences.webSecurity`, `session` and `partition`. A later window throws an error that names it, unless `orivon.json` lists a page for ' +
    'it: that page runs hidden beside the tab. `webPreferences.session`, or else `partition`, puts the window in that session. With ' +
    '`webSecurity: false` the window\'s page reads other sites\' answers, as in Electron: its `fetch`, and its asynchronous `XMLHttpRequest`, send a ' +
    'request to another origin through the shim\'s `http` or `https`, which needs the network permission of the host and carries the cookies of the ' +
    'window\'s session, never the person\'s, through its `webRequest` hooks. A request body is read whole before it leaves, and `cache`, `integrity` ' +
    'and `keepalive` are not applied. The tab\'s page is also main\'s, so main\'s `fetch` goes the same way.',
    'the first window is the tab, another one throws'),
  ...of('')('different', 'Menu', 'A menu is built and keeps its structure, and is never shown: a tab has no menu bar and no menu of the app\'s.',
    'built and never shown'),
  ...of('')('different', 'MenuItem', 'An item keeps what it was given. No menu is shown, so nothing calls its `click`.', 'kept and never shown'),
  ...of('')('different', 'Tray', 'Constructing one does nothing: a tab has no tray icon, so none is shown.', 'does nothing: a tab has no tray icon'),
  ...of('')('works', 'MessageChannelMain', '', ''),
  ...of('')('partial', 'WebContentsView',
    'A page in a frame of the tab, not a page of its own, with the members of `View`. Its first load opens it: a page `orivon.json` lists, ' +
    'which has its own runtime and modules as a later window\'s page has; `about:blank`; or a `data:` address of HTML, written into the frame so ' +
    'main scripts it with `executeJavaScript`. A written page has the Web3site\'s address and origin, and its `window.top` and `window.parent` are ' +
    'the tab\'s: `baseURLForDataURL` gives it only a `<base>` and the origin its requests are sent as. An `about:blank` page\'s requests are sent ' +
    'as origin `null`, those to the Web3site\'s own origin too. An `about:blank` page and a written page have no Node: their requests leave ' +
    'through the shim\'s `http` or `https` in the view\'s session, with its cookies and `webRequest` hooks, and the host needs the network ' +
    'permission: an answer of another origin is read only where CORS allows that origin, unless the view was made with `webSecurity: false`. A ' +
    'request carries `Origin` as the page\'s origin in Electron (to another origin, and to its own with a method other than GET or HEAD), the ' +
    '`User-Agent` of the session (the browser\'s own until `setUserAgent`), `Accept: */*`, `Accept-Encoding: identity` and the headers the page ' +
    'set, and no `Referer`, `Sec-Fetch-*`, `Accept-Language` or client hints unless a hook adds them. Of `webPreferences` only `session`, ' +
    '`partition` and `webSecurity` are read: `offscreen`, `sandbox`, `contextIsolation` and `backgroundThrottling` are not. A page of another site ' +
    'is refused with an error that names it: the Web3site frames only its own pages, and the tab could not script another site\'s. ' +
    `${VIEW_SHOWN} The \`webContents\` option throws.`,
    'a frame of the tab; a data: page has the tab\'s address'),
  ...of('')('partial', 'View', `A view that holds others. ${VIEW_SHOWN} A view with no page of its own paints nothing, its background colour ` +
    'included.', 'holds views; paints nothing of its own'),
  ...of('')('throws', 'BaseWindow', 'Throws an error that names it: the first window is the tab, a `BrowserWindow` whose page is the tab\'s, and a ' +
    'window with no page of its own has nothing to show. A `BrowserWindow`\'s `contentView` holds views.',
    'throws: the first window is a BrowserWindow, the tab'),
  ...of('globalShortcut')('inert', 'register isRegistered', 'Answer `false`, as Electron\'s do for a key another program holds: a tab cannot take ' +
    'keys from other apps, so nothing is registered and the callback is never called. A page hears keys while it has the focus, through its own ' +
    '`keydown`.', 'always false: a tab cannot take keys from other apps', { returns: false }),
  ...of('globalShortcut')('inert', 'registerAll unregister unregisterAll setSuspended', 'Do nothing: no key is registered, so no callback is ' +
    'called and none is left to unregister or suspend.', 'does nothing: a tab cannot take keys from other apps'),
  ...of('globalShortcut')('inert', 'isSuspended', 'Answers `false`: nothing is registered, so nothing is suspended.', 'always false', { returns: false }),
  ...of('', 'renderer')('different', 'remote',
    `The \`electron\` module itself, as \`@electron/remote\` is. ${ONE_REALM} Of the remote module's own members, \`getCurrentWindow\` answers the first ` +
    'window, the tab, and constructs it where main has not; `getCurrentWebContents` answers the tab\'s; `getGlobal` reads a global of the page, which main shares. ' +
    'In the page of a hidden window, the first two answer that window and its `webContents`, and every value of main\'s arrives as the page\'s own, ' +
    'as through Electron\'s remote module: data copied, and a function or another object a stand-in whose calls reach main\'s.',
    'the electron module itself')
]

const APP_ROWS: readonly SupportRow[] = [
  ...of('app')('works', 'whenReady isReady setName', '', ''),
  ...of('app')('partial', LISTEN,
    '`will-finish-launching`, `ready`, `web-contents-created`, `browser-window-created` and `open-url` fire. A listener for any other event is ' +
    'kept and never called: a tab has no dock and no second instance, and it closes without telling the page, so `window-all-closed`, ' +
    '`before-quit`, `will-quit` and `quit` never fire.',
    'only ready, open-url and the created events fire', { events: ['will-finish-launching', 'ready', 'web-contents-created', 'browser-window-created',
    'open-url'] }),
  ...of('app')('works', EMITTER, '', ''),
  ...of('app')('different', 'getVersion', NAME_AND_VERSION, 'answers from the manifest'),
  ...of('app')('different', 'getName', NAME_AND_VERSION, 'answers from package.json, else from the manifest'),
  ...of('app')('different', 'name', '`getName()` and `setName()` as a property: it reads `productName` or `name` of the app\'s `package.json`, else the ' +
    'name in the manifest, until it is assigned another. In a page with no main, reading it throws an error that names it until `whenReady()` has resolved.',
    'answers from package.json, else from the manifest'),
  ...of('app')('inert', 'dock', 'Reads `undefined`, as Electron\'s does on Windows and Linux: the dock is macOS only, and the platform here is Linux, so a ' +
    'call such as `app.dock.setBadge()` throws a `TypeError` as it does there. An app that opens its dock on macOS only never reaches it.',
    'always undefined: the dock is macOS only'),
  ...of('app')('different', 'getPath setPath setAppLogsPath getAppPath',
    'Every name `getPath` has on Linux answers at once, before `ready` too, with a folder inside the site\'s private folder: `userData`, ' +
    '`appData`, `home` and `sessionData` are that folder, and `temp`, `desktop`, `documents`, `downloads`, `music`, `pictures`, `videos`, ' +
    '`logs` and `crashDumps` are folders in it. None is a folder of the person\'s computer. `setPath` keeps the path it is given, and ' +
    '`getAppPath` answers where the build installed the app\'s files.',
    'a folder inside the site\'s private folder'),
  ...of('app')('different', 'isPackaged', 'Reads `true`, as in a packaged app.', 'always true'),
  ...of('app')('different', 'getLocale getSystemLocale getPreferredSystemLanguages getLocaleCountryCode',
    'Answer from the browser\'s languages (`navigator.language`, `navigator.languages`).',
    'answers from the browser\'s languages'),
  ...of('app')('different', 'requestSingleInstanceLock hasSingleInstanceLock releaseSingleInstanceLock',
    '`requestSingleInstanceLock` answers `true`: a tab is the one instance as far as the app can tell, and `second-instance` never fires.',
    'always the one instance'),
  ...of('app')('different', 'setAsDefaultProtocolClient isDefaultProtocolClient removeAsDefaultProtocolClient',
    'The person chooses which site opens a link. `setAsDefaultProtocolClient` asks them, after `ready`, after a click and for a scheme the manifest ' +
    'lists under `protocols`; it answers `true` only when the site already is the default, and before `ready` it answers `false` and asks nobody. ' +
    '`removeAsDefaultProtocolClient` answers `false`.',
    'the person chooses which site opens {0} links', { permission: 'protocols' }),
  ...of('app')('different', 'commandLine.appendSwitch commandLine.appendArgument commandLine.hasSwitch commandLine.getSwitchValue ' +
    'commandLine.removeSwitch userAgentFallback',
    'Kept and read back, and change nothing: there is no Chromium of the app\'s to pass a switch to, and the browser sends its own user agent.',
    'kept and read back; changes nothing'),
  ...of('app')('different', 'disableHardwareAcceleration enableSandbox', 'Do nothing before `ready`, and throw after it as Electron\'s do: the ' +
    'browser decides how the tab is drawn, and the tab is sandboxed already.', 'does nothing'),
  ...of('app')('different', 'getGPUFeatureStatus getAppMetrics', '`getGPUFeatureStatus` answers every feature as `enabled`, and `getAppMetrics` one ' +
    'process, the tab\'s, with no usage measured.', 'answers fixed values'),
  ...of('app')('different', 'quit exit relaunch',
    'A tab cannot close or restart itself: nothing quits, no quit event fires, and the app goes on running. Called before the first window has ' +
    'loaded, the page shows an error that names the call.',
    'does nothing: a tab cannot close or restart itself'),
  ...of('app')('inert', 'setAppUserModelId setLoginItemSettings setAboutPanelOptions showAboutPanel focus hide show addRecentDocument ' +
    'clearRecentDocuments setDesktopName disableDomainBlockingFor3DAPIs',
    'Do nothing: each sets up the desktop app, and a tab has none of it.', 'does nothing'),
  ...of('app')('inert', 'setBadgeCount setUserTasks isAccessibilitySupportEnabled isEmojiPanelSupported', 'Do nothing and answer `false`: a tab shows ' +
    'no badge and has no task list.', 'does nothing and answers false', { returns: false }),
  ...of('app')('inert', 'getBadgeCount badgeCount', 'Answer `0`: a tab shows no badge.', 'always 0', { returns: 0 }),
  ...of('app')('inert', 'isUnityRunning', 'Answers `false`, as Electron did on a Linux desktop that is not Unity: a tab is in no desktop\'s ' +
    'launcher. Electron 44 has no such function; it is here for an app written for an older one.', 'always false', { returns: false }),
  ...of('app')('inert', 'isHardwareAccelerationEnabled', 'Answers `true`.', 'always true', { returns: true }),
  ...of('app')('inert', 'getRecentDocuments', 'Answers an empty list.', 'always empty', { returns: [] }),
  ...of('app')('inert', 'getLoginItemSettings', 'Answers that nothing opens the app at login.', 'never opens at login',
    { returns: { openAtLogin: false, wasOpenedAtLogin: false, status: 'not-registered', executableWillLaunchAtLogin: false, launchItems: [] } }),
  ...of('app')('rejects', 'getFileIcon getGPUInfo', 'Reject with an error that names the function: a page cannot read a file\'s icon or the graphics ' +
    'hardware.', 'rejects by name')
]

const WINDOW_ROWS: readonly SupportRow[] = [
  ...of('BrowserWindow')('different', 'getAllWindows getFocusedWindow fromWebContents fromId', 'Answer among the windows the app constructed: the tab ' +
    'first, then any hidden one.', 'answers among the tab and its hidden windows'),
  ...each('BrowserWindow')('works', 'id webContents getTitle setTitle', 'The title is the document\'s own, which the tab shows.', ''),
  ...each('BrowserWindow')('partial', LISTEN,
    '`ready-to-show` fires once the page has painted, and `show` when a window created with `show: false` is shown. A listener for any other ' +
    `event is kept and never called, because ${NO_WINDOW} and does not tell the page: \`close\`, \`closed\`, \`focus\`, \`blur\`, \`resize\`, \`move\`, ` +
    '`minimize`, `maximize`, `enter-full-screen`, `leave-full-screen`, `enter-html-full-screen` and `leave-html-full-screen` among them.',
    'only ready-to-show and show fire', { events: ['ready-to-show', 'show'] }),
  ...each('BrowserWindow')('different', 'isVisible isFocused isMaximized isFullScreen',
    'Read the tab: `isVisible` is whether the tab is in the foreground (and `false` for a window created with `show: false` until `show()`), ' +
    '`isFocused` whether the document has the focus, `isMaximized` whether the browser window fills the screen, and `isFullScreen` whether the ' +
    'document shows an element full screen.',
    'reads the tab'),
  ...each('BrowserWindow')('different', 'getBounds getContentBounds getSize getContentSize', WINDOW_BOUNDS, 'the page\'s inner size'),
  ...each('BrowserWindow')('different', 'getPosition', WINDOW_BOUNDS, 'the browser window\'s place on the screen'),
  ...each('BrowserWindow')('different', 'show', WINDOW_SHOW, 'the tab is already on screen'),
  ...each('BrowserWindow')('different', 'focus', WINDOW_SHOW, 'focuses the page as far as a browser lets it'),
  ...each('BrowserWindow')('different', 'setBackgroundColor', WINDOW_SHOW, 'paints the page until it runs'),
  ...each('BrowserWindow')('different', 'send loadURL loadFile getURL reload openDevTools closeDevTools toggleDevTools isDevToolsOpened', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents'),
  ...each('BrowserWindow')('inert', 'close destroy', 'Do nothing: a page cannot close its tab, and `close` and `closed` never fire.', 'does nothing: ' +
    'a page cannot close its tab'),
  ...each('BrowserWindow')('partial', 'contentView getContentView', `A \`WebContentsView\` whose \`webContents\` is the window's, at the window's ` +
    `content size, which holds the window's views. ${VIEW_SHOWN}`, 'holds views; the first window\'s are drawn over the tab'),
  ...each('BrowserWindow')('throws', 'setContentView', 'Throws an error that names it: a window\'s content is its page, the tab\'s or a hidden ' +
    'one, and views are added to its `contentView`.', 'throws: add views to contentView'),
  ...each('BrowserWindow')('inert',
    'hide showInactive blur center maximize unmaximize minimize restore moveTop moveAbove flashFrame setSize setContentSize setBounds setContentBounds ' +
    'setPosition setMinimumSize setMaximumSize setResizable setMovable setMinimizable setMaximizable setFullScreenable setClosable setFocusable setEnabled ' +
    'setAlwaysOnTop setFullScreen setSimpleFullScreen setKiosk setSkipTaskbar setIcon setOverlayIcon setProgressBar setMenu removeMenu setMenuBarVisibility ' +
    'setAutoHideMenuBar setAspectRatio setOpacity setHasShadow setIgnoreMouseEvents setContentProtection setVisibleOnAllWorkspaces setSheetOffset ' +
    'setRepresentedFilename setDocumentEdited setParentWindow setVibrancy setBackgroundMaterial setTitleBarOverlay setWindowButtonVisibility setTouchBar ' +
    'setAppDetails setThumbnailClip setThumbnailToolTip setAutoHideCursor',
    `Do nothing: ${NO_WINDOW}, so a page cannot size, move, stack, hide or decorate it.`, 'does nothing: the browser owns the window'),
  ...each('BrowserWindow')('inert', 'isDestroyed isMinimized isAlwaysOnTop isKiosk isSimpleFullScreen isModal isMenuBarVisible isMenuBarAutoHide ' +
    'isDocumentEdited isVisibleOnAllWorkspaces isContentProtected isTabletMode hasShadow setThumbarButtons',
    'Answer `false`, as a plain tab would. A page cannot tell a minimized window from a hidden tab: `isVisible()` says that.', 'always false', { returns: false }),
  ...each('BrowserWindow')('inert', 'isResizable isMovable isMinimizable isMaximizable isFullScreenable isClosable isFocusable isEnabled', 'Answer ' +
    '`true`: the person can do each to the browser window.', 'always true', { returns: true }),
  ...each('BrowserWindow')('inert', 'getMinimumSize getMaximumSize', 'Answer `[0, 0]`: no limit is set.', 'always [0, 0]', { returns: [0, 0] }),
  ...each('BrowserWindow')('inert', 'getNormalBounds',
    'Answers an empty rectangle: a page does not know the window\'s size when it is not maximized.', 'always an empty rectangle', { returns: { x: 0,
    y: 0, width: 0, height: 0 } }),
  ...each('BrowserWindow')('inert', 'getOpacity', 'Answers `1`.', 'always 1', { returns: 1 }),
  ...each('BrowserWindow')('inert', 'getParentWindow getBrowserView', 'Answer `null`.', 'always null', { returns: null }),
  ...each('BrowserWindow')('inert', 'getChildWindows getBrowserViews', 'Answer an empty list.', 'always empty', { returns: [] })
]

const CONTENTS_ROWS: readonly SupportRow[] = [
  ...of('webContents')('different', 'getAllWebContents fromId getFocusedWebContents', 'Answer among the pages of the app\'s windows and views ' +
    'that are not closed. The tab\'s exists from the start, whether or not main constructs a window.', 'answers among the pages of the app\'s windows'),
  ...each('webContents')('works', 'id ipc getTitle isLoading isLoadingMainFrame', '', ''),
  ...each('webContents')('partial', 'mainFrame', 'Has `url`, `routingId` and `processId`; it is also `event.senderFrame`. Its other members read ' +
    '`undefined`.', 'has url, routingId and processId only'),
  ...each('webContents')('works', 'session', 'The window\'s session: the one `webPreferences.session` is, else the partition ' +
    '`webPreferences.partition` names, else the default session.', ''),
  ...each('webContents')('different', 'getURL',
    'Answers the address `loadURL` or `loadFile` was given, as it was given, with the page\'s live hash once the page runs. In a page with no ' +
    'main it answers the page\'s own address until a window loads another.',
    'the address the window was loaded with'),
  ...each('webContents')('different', 'loadURL loadFile',
    'A window\'s page is already there, so a load fetches nothing for it. The first load keeps the address, lets the page run and fires the load ' +
    'events. A later one moves the page to another path, query or hash under the same scheme and host, with `history.pushState` and a `popstate` ' +
    'event, and rejects with an error that names it for any other address. A view\'s first load opens its frame (see `WebContentsView`): a page ' +
    '`orivon.json` lists, `about:blank`, or a `data:` address of HTML written into the frame; `loadFile` of a view takes a listed page, and any other ' +
    'address is refused. Of the options only `baseURLForDataURL` is read, for a `data:` address: it is the written page\'s `<base>` and the origin ' +
    'its requests are sent as, never the page\'s own origin or address, which are the Web3site\'s. A page of `about:blank` or a `data:` address takes ' +
    'no later address.',
    'a window\'s page is open; a view\'s first load opens it'),
  ...each('webContents')('different', 'send postMessage',
    'Reach the page\'s `ipcRenderer` listeners of the channel in a later task, queued until the page\'s `dom-ready`. The arguments arrive ' +
    'copied, as Electron\'s IPC copies them.',
    'reaches the page\'s ipcRenderer listeners'),
  ...each('webContents')('partial', LISTEN,
    'The load events fire, in Electron\'s order: `did-start-loading`, `dom-ready`, `did-frame-finish-load`, `did-finish-load` and ' +
    '`did-stop-loading`; so do `ipc-message` and `ipc-message-sync`, and `destroyed` when a view\'s page is closed. A listener for any other ' +
    'event is kept and never called.',
    'only the load events, ipc-message and destroyed fire',
    { events: ['did-start-loading', 'dom-ready', 'did-frame-finish-load', 'did-finish-load', 'did-stop-loading', 'ipc-message', 'ipc-message-sync', 'destroyed'] }),
  ...each('webContents')('different', 'setWindowOpenHandler',
    'The windows the page asks for, with `window.open` or a link whose target is `_blank`, are put to the handler. `deny` opens nothing. `allow` ' +
    'leaves the window to the browser, which opens a tab: no `BrowserWindow` is made for it.',
    'allow opens a browser tab, not a BrowserWindow'),
  ...each('webContents')('different', 'executeJavaScript', CONTENTS_CODE, 'a window\'s one world; a view\'s page has a world of its own'),
  ...each('webContents')('different', 'insertCSS removeInsertedCSS', CONTENTS_CODE, 'a style element of the page'),
  ...each('webContents')('different', 'getUserAgent setUserAgent', '`setUserAgent` is kept and answered by `getUserAgent`; requests leave with the ' +
    'browser\'s own user agent.', 'kept; requests use the browser\'s user agent'),
  ...each('webContents')('different', 'getZoomFactor setZoomFactor getZoomLevel setZoomLevel', 'Set and read a CSS zoom of the page, the one ' +
    '`webFrame` sets, apart from the zoom the person set for the tab. A level is the factor 1.2 raised to it, as in Electron.', 'a CSS zoom of the page'),
  ...each('webContents')('different', 'focus', CONTENTS_FOCUS, 'focuses the page as far as a browser lets it'),
  ...each('webContents')('different', 'reload', CONTENTS_FOCUS, 'reload starts the app over'),
  ...each('webContents')('inert', 'openDevTools closeDevTools toggleDevTools', 'Do nothing: the browser\'s DevTools are the person\'s to open.',
    'does nothing: DevTools are the person\'s to open'),
  ...each('webContents')('inert', 'isDevToolsOpened isDevToolsFocused isCrashed isAudioMuted isCurrentlyAudible isBeingCaptured isOffscreen',
    'Answer `false`: the page lives as long as the tab, and a page cannot see the tab\'s DevTools or sound.', 'always false', { returns: false }),
  ...each('webContents')('works', 'isDestroyed', '', ''),
  ...each('webContents')('different', 'close', 'Closes a view\'s page: its frame goes, `destroyed` fires, `isDestroyed()` answers `true`, and a load ' +
    'or `executeJavaScript` rejects with an error that names it. The page of a window does nothing: a page cannot close its tab. ' +
    '`waitForBeforeUnload` is not read.', 'closes a view\'s page; a window\'s does nothing'),
  ...each('webContents')('works', 'debugger.attach debugger.detach debugger.isAttached', DEBUGGER, ''),
  ...each('webContents')('partial', 'debugger.sendCommand', DEBUGGER, 'only width and height of setDeviceMetricsOverride, on a view'),
  ...each('webContents')('different', 'isFocused', 'Answers whether the page\'s document has the focus, as `BrowserWindow.isFocused` does: a window and its ' +
    'page are one here.', 'reads the page\'s focus'),
  ...each('webContents')('inert', 'setAudioMuted setBackgroundThrottling setIgnoreMenuShortcuts setFrameRate setImageAnimationPolicy ' +
    'setWebRTCIPHandlingPolicy stop',
    'Do nothing: a page cannot mute, throttle, stop or close its tab.', 'does nothing'),
  ...each('webContents')('different', 'canGoBack canGoForward canGoToOffset navigationHistory.canGoBack navigationHistory.canGoForward ' +
    'navigationHistory.canGoToOffset', HISTORY_LIST + ' Answer whether it has an entry to go back to, forward to, or by that offset.',
    'reads the site\'s entries in the tab\'s history'),
  ...each('webContents')('different', 'goBack goForward goToIndex goToOffset navigationHistory.goBack navigationHistory.goForward ' +
    'navigationHistory.goToIndex navigationHistory.goToOffset',
    'Move the tab through its history with `history.back()`, `history.forward()` and `history.go()`, within the entries of the page\'s own site: where ' +
    'the matching `canGo` call answers `false` nothing happens, so the page never leaves its site by one, and an offset of 0 does nothing. A move to ' +
    'another document of the site loads that page, which starts the app over; a move between the entries of one document fires `popstate`.',
    'moves in the tab\'s history, within the site'),
  ...each('webContents')('different', 'navigationHistory.length navigationHistory.getActiveIndex', HISTORY_LIST + ' Answer how many entries it has, and the ' +
    'position of the current one.', 'counts the site\'s entries in the tab\'s history'),
  ...each('webContents')('inert', 'clearHistory navigationHistory.clear', 'Do nothing: the tab\'s history is the browser\'s, and a page cannot clear it.',
    'does nothing: the history is the browser\'s'),
  ...each('webContents')('inert', 'navigationHistory.removeEntryAtIndex', 'Answers `false`: a page cannot remove an entry of the tab\'s history.',
    'always false', { returns: false }),
  ...each('webContents')('rejects', 'navigationHistory.restore', 'Rejects with an error that names it: the tab\'s history is the browser\'s.',
    'rejects: the history is the browser\'s'),
  ...each('webContents')('inert', 'navigationHistory.getEntryAtIndex', 'Answers `null`: the web gives a page no title for an entry.', 'always null', { returns: null }),
  ...each('webContents')('inert', 'navigationHistory.getAllEntries', 'Answers an empty list: the web gives a page no title for an entry.', 'always empty',
    { returns: [] }),
  ...each('webContents')('inert', 'undo redo cut copy paste pasteAndMatchStyle delete selectAll unselect',
    'Do nothing: main cannot drive the page\'s editing. The page\'s own shortcuts and `document.execCommand` do.', 'does nothing: the page edits itself')
]

const VIEW_ROWS: readonly SupportRow[] = [
  ...each('WebContentsView')('works', 'webContents', '', ''),
  ...each('View')('works', 'children addChildView removeChildView setBounds getBounds setVisible getVisible setBorderRadius', '', ''),
  ...each('View')('partial', 'setBackgroundColor', 'Paints behind a view\'s page while the view is shown. A view with no page of its own paints ' +
    'nothing.', 'paints only behind a view\'s page'),
  ...each('View')('partial', LISTEN, '`bounds-changed` fires in a later task after `setBounds`. A listener for any other event is kept and never ' +
    'called.', 'only bounds-changed fires', { events: ['bounds-changed'] })
]

const IPC_ROWS: readonly SupportRow[] = [
  ...of('ipcMain')('works', `handle handleOnce removeHandler ${LISTEN}`,
    `${ONE_REALM} Arguments and answers are copied all the same, as Electron's IPC copies them: an instance of a class arrives as a plain ` +
    'object of its own data, a `Buffer` as a `Uint8Array`, and a function, a promise, a DOM node or a `Blob` throws ' +
    '`An object could not be cloned.` at the send. The event carries `sender`, `senderFrame`, `frameId`, `processId`, `reply`, ' +
    '`returnValue` and `ports`.',
    ''),
  ...of('ipcMain')('works', EMITTER, 'A message from a page is delivered by calling `emit`, read at each delivery, so an app that replaces ' +
    '`ipcMain.emit` sees every one.', ''),
  ...of('ipcRenderer', 'renderer')('works', `send invoke ${LISTEN}`,
    '`send` reaches the main-side listeners of its channel in a later task, never the `ipcRenderer` ones. `invoke` rejects, as Electron\'s does, ' +
    'on a channel with no handler. Their arguments are copied as Electron\'s IPC copies them, in the tab as in a hidden window.',
    ''),
  ...of('ipcRenderer', 'renderer')('different', 'sendSync', 'Delivers what the page sent earlier, then runs the channel\'s main-side listeners on the ' +
    'spot and answers what one set as `returnValue`. Throws an error that names it when none set it.', 'answers on the spot; throws when no listener answers'),
  ...of('ipcRenderer', 'renderer')('works', 'postMessage', '', ''),
  ...of('ipcRenderer', 'renderer')('inert', 'sendToHost', 'Does nothing: only the host of a `<webview>` hears it, and no page here is a guest.',
    'does nothing: no page is a webview guest'),
  ...of('contextBridge', 'renderer')('works', 'exposeInMainWorld',
    'Assigns the API itself to `window[key]` before the page\'s own code runs: the page receives the same objects, live and unfrozen, not copies.', ''),
  ...of('contextBridge', 'renderer')('different', 'exposeInIsolatedWorld', 'Does what `exposeInMainWorld` does, whatever the world id: there is ' +
    'one world, so the API is on the page\'s `window` and the bridge keeps nothing from the page.', 'the API is on the page\'s window; nothing is isolated'),
  ...of('contextBridge', 'renderer')('throws', 'executeInMainWorld', 'Throws an error that names it: there is one world, so a preload calls the ' +
    'page\'s functions itself.', 'throws: there is one world')
]

export const SUPPORT_ROWS: readonly SupportRow[] = [...EXPORT_ROWS, ...APP_ROWS, ...WINDOW_ROWS, ...CONTENTS_ROWS, ...VIEW_ROWS, ...IPC_ROWS, ...MODULE_ROWS]

/** A module beside `electron` that code imports by a specifier of its own: each row's `api` is a member of it. */
export interface ModuleRows {
  /** The specifier, which is the module's name in `support.json`. */
  readonly name: string
  readonly about: string
  readonly rows: readonly SupportRow[]
}

/** `@electron/remote/main`, the remote module's main side. */
export const REMOTE_MAIN_MODULE: ModuleRows = {
  name: '@electron/remote/main',
  about: 'The main side of `@electron/remote`, which here is the `electron` module itself, so there is no bridge to set up. ' +
    'No member but `initialize` and `enable` works.',
  rows: of('')('inert', 'initialize enable', `Do nothing: in Electron they let a page reach main's objects. ${ONE_REALM}`,
    'does nothing: main and the page run in one realm')
}
