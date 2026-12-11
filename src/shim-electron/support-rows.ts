// What each member of `electron` does in an Orivon tab, as data: one row per member an app is known to reach. The
// rows are the one source for what must agree: the layer that gives a member what its row says where no file built
// it (`inert.ts`), the `electron.*` modules of the package's `support.json`, and through that file the docs table
// and a build's support report.
//
// A member no row names follows one rule, `UNLISTED`, which `inert.ts` makes true and the `electron` module of the
// table states. An export no row names at all is listed in `support.json` under `missing.electron`.
//
// This file imports nothing: the script that writes `support.json` loads it as it is, with no bundler.

/** What calling the member does. */
export type SupportBehaviour =
  /** As in Electron. */
  | 'works'
  /** As in Electron for part of its options or arguments; `note` says which part. */
  | 'partial'
  /** Does its job another way, or answers something else; `note` says what. */
  | 'different'
  /** Does nothing and answers `returns`, or reads `returns` where the member is a property; a listener or handler it is given is never called. */
  | 'inert'
  /** Answers a promise that rejects, naming the member. */
  | 'rejects'
  /** Throws, naming the member. */
  | 'throws'

/** How the docs table and the build's report file a row. `security` is a row whose difference protects the person. */
export type SupportLevel = 'full' | 'partial' | 'different' | 'security' | 'unsupported'

/** A value `support.json` can hold. */
export type SupportValue = null | boolean | number | string | readonly SupportValue[] | { readonly [key: string]: SupportValue }

export interface SupportRow {
  /**
   * The member as code reaches it from the module: `app.getPath`, `session.setProxy`, `BrowserWindow`. The first
   * segment names the export, and so the `electron.<export>` module of `support.json`; the rest is the member
   * there. A name with one segment is the export itself, a member of the module `electron`; where the export is an
   * object and the row says `throws`, the row speaks of every function of it.
   */
  readonly api: string
  /** `static`: read off the export (`app.getPath`, `BrowserWindow.getAllWindows`). `instance`: read off an object of that class (`BrowserWindow.show`). */
  readonly kind: 'static' | 'instance'
  readonly behaviour: SupportBehaviour
  /** Stated only where it is not the one `behaviour` gives (`LEVEL_OF_BEHAVIOUR`). */
  readonly level?: SupportLevel
  /** What an `inert` member answers, a fresh copy at each call. Left out, it answers `undefined`. */
  readonly returns?: SupportValue
  /** For an emitter: the events that do fire. A listener for any other is kept and never called. */
  readonly events?: readonly string[]
  /** The sentence of the docs table, in markdown. */
  readonly note: string
  /** The short line a build prints beside a use of the member. `{0}` stands for the call's first literal argument. */
  readonly report: string
  /** Where Electron offers the member. */
  readonly side: 'main' | 'renderer' | 'both'
  /** The manifest permission a use of the member implies. */
  readonly permission?: string
}

export const LEVEL_OF_BEHAVIOUR: Readonly<Record<SupportBehaviour, SupportLevel>> = {
  works: 'full',
  partial: 'partial',
  different: 'different',
  inert: 'different',
  rejects: 'unsupported',
  throws: 'unsupported'
}

/** The level a row is filed under. */
export function levelOf (row: Pick<SupportRow, 'behaviour' | 'level'>): SupportLevel {
  return row.level ?? LEVEL_OF_BEHAVIOUR[row.behaviour]
}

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
  webContents: 'The page of a window, as main reaches it',
  ipcMain: 'Shares the page with ipcRenderer',
  ipcRenderer: 'Shares the page with ipcMain',
  contextBridge: 'The preload\'s API',
  dialog: 'The file pickers',
  shell: 'Opening a link',
  clipboard: 'Text, copied after a click and read during a paste',
  safeStorage: 'Encryption with a key the browser keeps for the site',
  desktopCapturer: 'Sharing a screen, a window or a tab',
  powerSaveBlocker: 'Keeping the screen on',
  session: 'The browser owns the session',
  protocol: 'Schemes of the desktop app',
  net: 'Requests are the page\'s own',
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

type More = Pick<SupportRow, 'level' | 'returns' | 'events' | 'permission'>

/** The rows of one export: `names` are its members, separated by spaces, that share a behaviour, a note and a report line. */
function rowsOf (owner: string, kind: SupportRow['kind'], side: SupportRow['side']) {
  return (behaviour: SupportBehaviour, names: string, note: string, report: string, more: More = {}): SupportRow[] =>
    names.split(' ').map((name) => ({ api: owner === '' ? name : `${owner}.${name}`, kind, behaviour, ...more, note, report, side }))
}
/** Rows of members read off the export `owner`; `''` is the exports themselves. */
const of = (owner: string, side: SupportRow['side'] = 'main') => rowsOf(owner, 'static', side)
/** Rows of members read off each object of the class or kind `owner`: a window, a `webContents`, a session. */
const each = (owner: string, side: SupportRow['side'] = 'main') => rowsOf(owner, 'instance', side)

const LISTEN = 'on once addListener removeListener off removeAllListeners'
const EMITTER = 'emit listenerCount listeners eventNames prependListener prependOnceListener setMaxListeners getMaxListeners'
const ONE_REALM = 'Main and the page run in one realm here, so nothing crosses a process.'
const NO_WINDOW = 'the browser owns the tab\'s window'

const EXPORT_ROWS: readonly SupportRow[] = [
  ...of('')('partial', 'BrowserWindow',
    'The first window constructed is the tab: its size, frame and other options are not applied, but for `show` and `backgroundColor`. ' +
    'A later window throws an error that names it, unless `orivon.json` lists a page for it: that page runs hidden beside the tab.',
    'the first window is the tab, another one throws'),
  ...of('')('different', 'Menu', 'A menu is built and keeps its structure, and is never shown: a tab has no menu bar and no menu of the app\'s.',
    'built and never shown'),
  ...of('')('different', 'MenuItem', 'An item keeps what it was given. No menu is shown, so nothing calls its `click`.', 'kept and never shown'),
  ...of('')('different', 'Tray', 'Constructing one does nothing: a tab has no tray icon, so none is shown.', 'does nothing: a tab has no tray icon'),
  ...of('')('works', 'MessageChannelMain', '', ''),
  ...of('')('throws', 'globalShortcut', 'Throws an error that names the function, whichever of its functions is called: a tab cannot take keys ' +
    'from other apps. A page hears keys while it has the focus, through its own `keydown`.', 'a tab cannot take keys from other apps'),
  ...of('', 'renderer')('different', 'remote',
    `The \`electron\` module itself, as \`@electron/remote\` is. ${ONE_REALM} Of the remote module's own members, \`getCurrentWindow\` answers the first ` +
    'window, the tab, and constructs it where main has not; `getCurrentWebContents` answers the tab\'s; `getGlobal` reads a global of the page, which main shares.',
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
  ...of('app')('different', 'getVersion getName',
    'Answer before `ready`. `getVersion` is the version in the manifest. `getName` is `productName` or `name` of the app\'s `package.json`, else ' +
    'the name in the manifest, until `setName` gives another. In a page with no main, each throws an error that names it until `whenReady()` has resolved.',
    'answers from the manifest'),
  ...of('app')('different', 'getPath setPath setAppLogsPath getAppPath',
    'Every name `getPath` has on Linux answers at once, before `ready` too, with a folder inside the site\'s private folder: `userData`, ' +
    '`appData`, `home` and `sessionData` are that folder, and `temp`, `desktop`, `documents`, `downloads`, `music`, `pictures`, `videos`, ' +
    '`logs` and `crashDumps` are folders in it. None is a folder of the person\'s computer. `setPath` keeps the path it is given, and ' +
    '`getAppPath` answers where the build installed the app\'s files.',
    'a folder inside the site\'s private folder'),
  ...of('app')('different', 'isPackaged getLocale getSystemLocale getPreferredSystemLanguages getLocaleCountryCode',
    '`isPackaged` reads `true`. The locale members answer from the browser\'s languages (`navigator.language`, `navigator.languages`).',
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
  ...of('app')('inert', 'isHardwareAccelerationEnabled', 'Answers `true`.', 'always true', { returns: true }),
  ...of('app')('inert', 'getRecentDocuments', 'Answers an empty list.', 'always empty', { returns: [] }),
  ...of('app')('inert', 'getLoginItemSettings', 'Answers that nothing opens the app at login.', 'never opens at login',
    { returns: { openAtLogin: false, wasOpenedAtLogin: false, status: 'not-registered', executableWillLaunchAtLogin: false, launchItems: [] } }),
  ...of('app')('rejects', 'getFileIcon getGPUInfo', 'Reject with an error that names the function: a page cannot read a file\'s icon or the graphics ' +
    'hardware.', 'rejects by name')
]

const WINDOW_ROWS: readonly SupportRow[] = [
  ...of('BrowserWindow')('different', 'getAllWindows getFocusedWindow fromWebContents fromId', 'Answer among the windows the app constructed: the tab ' +
    'first, then any hidden one.', 'answers the window that is the tab'),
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
  ...each('BrowserWindow')('different', 'getBounds getContentBounds getSize getPosition', 'Answer the page\'s inner size, at the browser window\'s ' +
    'place on the screen. A tab has no frame, so the content bounds are the same.', 'the page\'s inner size'),
  ...each('BrowserWindow')('different', 'show focus setBackgroundColor',
    '`show` makes nothing appear, the tab being on screen already; a window created with `show: false` turns visible and emits `show`. `focus` ' +
    'focuses the page as far as a browser lets a page take focus. `setBackgroundColor` paints the page until it runs, as the option does.',
    'the tab is already on screen'),
  ...each('BrowserWindow')('different', 'send loadURL loadFile getURL reload openDevTools closeDevTools toggleDevTools isDevToolsOpened', 'Forwarded ' +
    'to the window\'s `webContents`, whose rows say what each does.', 'as the same member of webContents'),
  ...each('BrowserWindow')('inert', 'close destroy', 'Do nothing: a page cannot close its tab, and `close` and `closed` never fire.', 'does nothing: ' +
    'a page cannot close its tab'),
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
  ...of('webContents')('different', 'getAllWebContents fromId getFocusedWebContents', 'Answer among the pages of the app\'s windows. The tab\'s ' +
    'exists from the start, whether or not main constructs a window.', 'answers the tab\'s page'),
  ...each('webContents')('works', 'id ipc getTitle isLoading', '', ''),
  ...each('webContents')('partial', 'mainFrame', 'Has `url`, `routingId` and `processId`; it is also `event.senderFrame`. Its other members read ' +
    '`undefined`.', 'has url, routingId and processId only'),
  ...each('webContents')('different', 'session', 'The default session: every window is in the one session a tab has.', 'the one session of the tab'),
  ...each('webContents')('different', 'getURL',
    'Answers the address `loadURL` or `loadFile` was given, as it was given, with the page\'s live hash once the page runs. In a page with no ' +
    'main it answers the page\'s own address until a window loads another.',
    'the address the window was loaded with'),
  ...each('webContents')('different', 'loadURL loadFile',
    'Fetch nothing: the page is already there. The first load keeps the address, lets the page run and fires the load events. A later one moves ' +
    'the page to another path, query or hash under the same scheme and host, with `history.pushState` and a `popstate` event, and rejects with an ' +
    'error that names it for any other address.',
    'answers the page already open'),
  ...each('webContents')('different', 'send postMessage',
    'Reach the page\'s `ipcRenderer` listeners of the channel in a later task, queued until the page\'s `dom-ready`. In the tab the arguments ' +
    'arrive as the same objects, not copies.',
    'reaches the page\'s ipcRenderer listeners'),
  ...each('webContents')('partial', LISTEN,
    'The load events fire, in Electron\'s order: `did-start-loading`, `dom-ready`, `did-frame-finish-load`, `did-finish-load` and ' +
    '`did-stop-loading`; so do `ipc-message` and `ipc-message-sync`. A listener for any other event is kept and never called.',
    'only the load events and ipc-message fire',
    { events: ['did-start-loading', 'dom-ready', 'did-frame-finish-load', 'did-finish-load', 'did-stop-loading', 'ipc-message', 'ipc-message-sync'] }),
  ...each('webContents')('different', 'setWindowOpenHandler',
    'The windows the page asks for, with `window.open` or a link whose target is `_blank`, are put to the handler. `deny` opens nothing. `allow` ' +
    'leaves the window to the browser, which opens a tab: no `BrowserWindow` is made for it.',
    'allow opens a browser tab, not a BrowserWindow'),
  ...each('webContents')('different', 'executeJavaScript insertCSS removeInsertedCSS',
    '`executeJavaScript` runs the code in the page with the page\'s own `eval`, once it has stopped loading: there is one world, so the code sees ' +
    'what the preload and the page defined. `insertCSS` adds a `style` element to the page.',
    'runs in the page\'s one world'),
  ...each('webContents')('different', 'getUserAgent setUserAgent', '`setUserAgent` is kept and answered by `getUserAgent`; requests leave with the ' +
    'browser\'s own user agent.', 'kept; requests use the browser\'s user agent'),
  ...each('webContents')('different', 'getZoomFactor setZoomFactor', 'Set and read a CSS zoom of the page, apart from the zoom the person set for the ' +
    'tab.', 'a CSS zoom of the page'),
  ...each('webContents')('different', 'focus reload', '`focus` focuses the page as far as a browser lets a page take focus. `reload` reloads the tab, ' +
    'which starts the app over, main included.', 'reload starts the app over'),
  ...each('webContents')('inert', 'openDevTools closeDevTools toggleDevTools', 'Do nothing: the browser\'s DevTools are the person\'s to open.',
    'does nothing: DevTools are the person\'s to open'),
  ...each('webContents')('inert', 'isDevToolsOpened isDevToolsFocused isDestroyed isCrashed isAudioMuted isCurrentlyAudible isBeingCaptured ' +
    'isOffscreen canGoBack canGoForward canGoToOffset',
    'Answer `false`: the page lives as long as the tab, and a page cannot see the tab\'s DevTools, sound or history.', 'always false', { returns: false }),
  ...each('webContents')('inert', 'isFocused', 'Answers `true`.', 'always true', { returns: true }),
  ...each('webContents')('inert', 'setAudioMuted setBackgroundThrottling setIgnoreMenuShortcuts setFrameRate setImageAnimationPolicy ' +
    'setWebRTCIPHandlingPolicy stop close',
    'Do nothing: a page cannot mute, throttle, stop or close its tab.', 'does nothing'),
  ...each('webContents')('inert', 'goBack goForward goToIndex goToOffset clearHistory navigationHistory.goBack navigationHistory.goForward ' +
    'navigationHistory.goToIndex navigationHistory.goToOffset navigationHistory.clear',
    'Do nothing: the tab\'s history is the browser\'s. The page moves in it itself, with `history.back()`.', 'does nothing: the history is the browser\'s'),
  ...each('webContents')('inert', 'navigationHistory.canGoBack navigationHistory.canGoForward navigationHistory.canGoToOffset ' +
    'navigationHistory.removeEntryAtIndex', 'Answer `false`.', 'always false', { returns: false }),
  ...each('webContents')('rejects', 'navigationHistory.restore', 'Rejects with an error that names it: the tab\'s history is the browser\'s.',
    'rejects: the history is the browser\'s'),
  ...each('webContents')('inert', 'navigationHistory.length', 'Answers `1`.', 'always 1', { returns: 1 }),
  ...each('webContents')('inert', 'navigationHistory.getActiveIndex', 'Answers `0`.', 'always 0', { returns: 0 }),
  ...each('webContents')('inert', 'navigationHistory.getEntryAtIndex', 'Answers `null`.', 'always null', { returns: null }),
  ...each('webContents')('inert', 'navigationHistory.getAllEntries', 'Answers an empty list.', 'always empty', { returns: [] }),
  ...each('webContents')('inert', 'undo redo cut copy paste pasteAndMatchStyle delete selectAll unselect',
    'Do nothing: main cannot drive the page\'s editing. The page\'s own shortcuts and `document.execCommand` do.', 'does nothing: the page edits itself')
]

const IPC_ROWS: readonly SupportRow[] = [
  ...of('ipcMain')('different', `handle handleOnce removeHandler ${LISTEN}`,
    `${ONE_REALM} In the tab, arguments and answers arrive as the same objects, not copies, so a function passes where Electron would throw; the ` +
    'page of a hidden window gets copies. The event carries `sender`, `senderFrame`, `frameId`, `processId`, `reply`, `returnValue` and `ports`.',
    'runs in the page; arguments are not copied'),
  ...of('ipcMain')('works', EMITTER, 'A message from a page is delivered by calling `emit`, read at each delivery, so an app that replaces ' +
    '`ipcMain.emit` sees every one.', ''),
  ...of('ipcRenderer', 'renderer')('different', `send invoke ${LISTEN}`,
    '`send` reaches the main-side listeners of its channel in a later task, never the `ipcRenderer` ones. `invoke` rejects, as Electron\'s does, ' +
    'on a channel with no handler.',
    'runs in the page; arguments are not copied'),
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

const DESKTOP_ROWS: readonly SupportRow[] = [
  ...of('dialog')('partial', 'showOpenDialog',
    'Opens Orivon\'s picker, and needs a click or a key press just before. The paths it answers are stand-ins (`/orivon/picked/...`) that `fs` ' +
    'reads and writes. `filters`, `defaultPath`, `title`, `buttonLabel` and `message` are not applied.',
    'opens Orivon\'s picker; needs a click just before'),
  ...of('dialog')('partial', 'showSaveDialog',
    'Opens the browser\'s save dialog, with the last part of `defaultPath` as the name and `filters` as file types, and answers a stand-in path ' +
    'that `fs` writes. The file exists, empty, as soon as the person chooses it.',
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
  ...of('shell', 'both')('throws', 'openPath showItemInFolder trashItem beep readShortcutLink writeShortcutLink', 'Throw an error that names the ' +
    'function: each acts on the desktop or on the person\'s files, which a tab does not reach.', 'throws: a tab does not reach the desktop'),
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

const SESSION_ROWS: readonly SupportRow[] = [
  ...of('session')('different', 'defaultSession fromPartition fromPath', 'A tab has one session, the browser\'s for this site, and no partition of ' +
    'the app\'s: `fromPartition` and `fromPath` answer `defaultSession` whatever they are given.', 'answers the one session of the tab'),
  ...each('session')('different', 'getUserAgent setUserAgent', '`getUserAgent` answers the page\'s user agent until `setUserAgent` is given another, ' +
    'then that one. Requests leave with the browser\'s own.', 'kept; requests use the browser\'s user agent'),
  ...each('session')('different', 'fetch protocol cookies webRequest', '`fetch` is the page\'s own `fetch` and `protocol` the `protocol` module. ' +
    '`cookies` and `webRequest` are there to call: their rows say what each member does.', 'the page\'s own fetch'),
  ...each('session')('partial', LISTEN, 'A listener is kept and never called: `will-download` and the session\'s other events do not fire in a tab.',
    'kept and never called', { events: [] }),
  ...each('session')('rejects', 'setProxy', 'Rejects with an error that names it: the route is Orivon\'s own setting. It never does nothing, so that ' +
    'nobody believes a proxy is in use when it is not.', 'the route is Orivon\'s own setting'),
  ...each('session')('rejects', 'cookies.get cookies.set cookies.remove cookies.flushStore', 'Reject with an error that names the function: the ' +
    'browser keeps the site\'s cookies, and a page reaches its own through `document.cookie`.', 'rejects: the browser keeps the cookies'),
  ...each('session')('rejects', 'clearCache clearStorageData clearAuthCache clearHostResolverCache clearCodeCaches clearData closeAllConnections',
    'Reject with an error that names the function: the browser owns the site\'s cache, storage and connections. A page clears its own storage with ' +
    '`caches`, `localStorage` and `indexedDB`.',
    'rejects: the browser owns the cache and storage'),
  ...each('session')('inert', 'webRequest.onBeforeRequest webRequest.onBeforeSendHeaders webRequest.onSendHeaders webRequest.onHeadersReceived ' +
    'webRequest.onResponseStarted webRequest.onBeforeRedirect webRequest.onCompleted webRequest.onErrorOccurred',
    'The listener is never called: requests leave as the browser sends them, unchanged and unblocked.', 'never called: requests leave unchanged'),
  ...each('session')('inert', 'setPermissionRequestHandler setPermissionCheckHandler setDevicePermissionHandler setDisplayMediaRequestHandler ' +
    'setBluetoothPairingHandler setCertificateVerifyProc setUSBProtectedClassesHandler',
    'The handler is never called: permissions are the ones the person granted the site, and the browser checks certificates itself.', 'never called: ' +
    'the person grants permissions'),
  ...each('session')('inert', 'setSpellCheckerLanguages setSpellCheckerEnabled setDownloadPath flushStorageData preconnect', 'Do nothing: spell ' +
    'checking, downloads and storage are the browser\'s.', 'does nothing'),
  ...each('session')('inert', 'getSpellCheckerLanguages', 'Answers an empty list.', 'always empty', { returns: [] }),
  ...each('session')('inert', 'isPersistent', 'Answers `true`.', 'always true', { returns: true }),
  ...of('protocol')('inert', 'handle', 'Does nothing: Orivon serves the site\'s own files. The handler is kept and never called, so the scheme is ' +
    'not served and a request to it fails.', 'does nothing: {0}:// is not served'),
  ...of('protocol')('inert', 'registerSchemesAsPrivileged unhandle', 'Do nothing: Orivon serves the site\'s own files, and no scheme of the app\'s.',
    'does nothing: a scheme of the app\'s is not served'),
  ...of('protocol')('different', 'isProtocolHandled', 'Answers whether `handle` was given the scheme, though nothing serves it.', 'true for a scheme ' +
    'given to handle; nothing serves it'),
  ...of('protocol')('throws', 'registerFileProtocol registerBufferProtocol registerStringProtocol registerHttpProtocol registerStreamProtocol ' +
    'interceptFileProtocol interceptBufferProtocol interceptStringProtocol interceptHttpProtocol interceptStreamProtocol',
    'Throw an error that names the function: a page cannot serve or intercept a scheme.', 'throws: a page cannot serve a scheme'),
  ...of('net')('different', 'fetch', 'The page\'s own `fetch`: the browser\'s rules apply (CORS, its own cookies and cache), and no session or proxy ' +
    'of the app\'s. A `file:` address of the app\'s own files is asked of the site.', 'the page\'s own fetch; the browser\'s rules apply'),
  ...of('net')('works', 'isOnline online', 'Read `navigator.onLine`.', ''),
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
    'decides it otherwise; it does not change what the page\'s own media queries match.',
    'follows the person\'s colour scheme'),
  ...of('nativeTheme')('different', 'shouldUseHighContrastColors shouldUseInvertedColorScheme inForcedColorsMode prefersReducedTransparency',
    'Each reads its own media query: `prefers-contrast`, `inverted-colors`, `forced-colors` and `prefers-reduced-transparency`.', 'reads the matching media query'),
  ...of('nativeTheme')('inert', 'shouldDifferentiateWithoutColor', 'Reads `false`.', 'always false', { returns: false }),
  ...of('nativeTheme')('partial', LISTEN, '`updated` fires when one of the answers changes. No other event exists.', 'updated fires when an answer ' +
    'changes', { events: ['updated'] }),
  ...of('screen')('different', 'getPrimaryDisplay getAllDisplays getDisplayMatching getDisplayNearestPoint',
    'Answer one display, the one the tab is on, read from the page\'s `screen`: its size, work area, scale factor and rotation. A page sees no other display.',
    'answers the one display the tab is on'),
  ...of('screen')('different', 'getCursorScreenPoint', 'Answers where the pointer last moved over the page, and `{ x: 0, y: 0 }` before it has.',
    'the pointer\'s last place over the page'),
  ...of('screen')('partial', LISTEN, 'A listener is kept and never called: a page is not told when a display is added, removed or changed.', 'kept ' +
    'and never called', { events: [] }),
  ...of('screen')('throws', 'dipToScreenPoint screenToDipPoint dipToScreenRect screenToDipRect', 'Throw an error that names the function.', 'throws by name'),
  ...of('webFrame', 'renderer')('different', 'setZoomFactor getZoomFactor setZoomLevel getZoomLevel', 'Set and read a CSS zoom of the page, apart ' +
    'from the zoom the person set for the tab. A level is the factor 1.2 raised to it, as in Electron.', 'a CSS zoom of the page'),
  ...of('webFrame', 'renderer')('different', 'executeJavaScript executeJavaScriptInIsolatedWorld insertCSS removeInsertedCSS',
    '`executeJavaScript` runs the code with the page\'s own `eval`, and `executeJavaScriptInIsolatedWorld` runs its scripts the same way whatever the ' +
    'world id: there is one world. `insertCSS` adds a `style` element to the page and answers the key that removes it.',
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

export const SUPPORT_ROWS: readonly SupportRow[] = [
  ...EXPORT_ROWS, ...APP_ROWS, ...WINDOW_ROWS, ...CONTENTS_ROWS, ...IPC_ROWS, ...DESKTOP_ROWS, ...SESSION_ROWS, ...SHELL_ROWS, ...SYSTEM_ROWS
]
