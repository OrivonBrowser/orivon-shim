// The support rows of `app`.

import { ELSEWHERE, LISTEN, of, type SupportRow } from '../support-row.ts'
import { EMITTER } from './shared.ts'

const NAME_AND_VERSION = 'Answer before `ready`. `getVersion` is `version` of the app\'s `package.json`, else the version in the manifest. `getName` is ' +
  '`productName` or `name` of the same file, else the name in the manifest, until `setName` gives another. In a page with no main, each throws an error that names it ' +
  'until `whenReady()` has resolved.'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The site\'s own details, its folders and the links it opens'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('app')('works', 'whenReady isReady setName', '', ''),
  ...of('app')('different', LISTEN, '`will-finish-launching`, `ready`, `web-contents-created`, `browser-window-created`, `session-created`, `open-url`, `second-instance`, `browser-window-focus` and ' +
    '`browser-window-blur` fire. `login` fires when a session\'s proxy asks for a name and password (`authInfo.isProxy`, Basic only, ' +
    'else `net::ERR_PROXY_AUTH_UNSUPPORTED`), with no `webContents`; a server\'s own `401` does not fire it. `before-quit`, `will-quit`, `quit` and `window-all-closed` fire from `app.quit()`, from the app closing its ' +
    'window, and as the page is reloaded or left. A tab, window or browser that the person closes runs no script of the page, so none of them ' +
    'fires then: save what must be kept as it changes. `activate`, `open-file` and the other events of macOS never fire, and nor do the ones ' +
    'only a dock or a file association gives.', 'closing the tab or browser fires no quit event', { events: ['will-finish-launching', 'ready', 'web-contents-created', 'browser-window-created',
    'session-created', 'login', 'open-url', 'second-instance', 'browser-window-focus', 'browser-window-blur', 'before-quit', 'will-quit', 'quit', 'window-all-closed'], level: 'partial', limit: 'The quit events do not fire when the person closes the tab or the browser, and `login` fires only for a proxy that asks for Basic credentials, never for a server.', fix: 'core' }),
  ...of('app')('works', EMITTER, '', ''),
  ...of('app')('different', 'getVersion', NAME_AND_VERSION, 'answers from the manifest'),
  ...of('app')('different', 'getName', NAME_AND_VERSION, 'answers from package.json, else from the manifest'),
  ...of('app')('different', 'name', '`getName()` and `setName()` as a property: it reads `productName` or `name` of the app\'s `package.json`, else the ' +
    'name in the manifest, until it is assigned another. In a page with no main, reading it throws an error that names it until `whenReady()` has resolved.',
    'answers from package.json, else from the manifest'),
  ...of('app')('inert', 'dock', 'Reads `undefined`, as Electron\'s does on Windows and Linux: the dock is macOS only, and the platform here is Linux, so a ' +
    'call such as `app.dock.setBadge()` throws a `TypeError` as it does there. An app that opens its dock on macOS only never reaches it.', 'always undefined: the dock is macOS only', { ...ELSEWHERE }),
  ...of('app')('different', 'getPath', 'Every name `getPath` has on Linux answers at once, before `ready` too, with a folder inside the site\'s private folder: `userData`, ' +
    '`appData`, `home` and `sessionData` are that folder, and `temp`, `desktop`, `documents`, `downloads`, `music`, `pictures`, `videos`, ' +
    '`logs` and `crashDumps` are folders in it. None is a folder of the person\'s computer. `setPath` keeps the path it is given, and ' +
    '`getAppPath` answers where the build installed the app\'s files. A file written straight into `downloads`, once it has been quiet for half a ' +
    'second, is also handed to the browser as a download, once per content; `.part`, `.tmp` and `.crdownload` files are not.', 'a folder in the site; downloads files are also downloaded', { level: 'partial', limit: 'Every folder is inside the site\'s private folder: the person\'s real Desktop, Documents, Downloads and home cannot be reached, to protect their files.', fix: 'rule' }),
  ...of('app')('different', 'setPath setAppLogsPath getAppPath', 'Every name `getPath` has on Linux answers at once, before `ready` too, with a folder inside the site\'s private folder: `userData`, ' +
    '`appData`, `home` and `sessionData` are that folder, and `temp`, `desktop`, `documents`, `downloads`, `music`, `pictures`, `videos`, ' +
    '`logs` and `crashDumps` are folders in it. None is a folder of the person\'s computer. `setPath` keeps the path it is given, and ' +
    '`getAppPath` answers where the build installed the app\'s files. A file written straight into `downloads`, once it has been quiet for half a ' +
    'second, is also handed to the browser as a download, once per content; `.part`, `.tmp` and `.crdownload` files are not.', 'a folder in the site; downloads files are also downloaded'),
  ...of('app')('different', 'isPackaged', 'Reads `true`, as in a packaged app.', 'always true'),
  ...of('app')('different', 'getLocale getSystemLocale getPreferredSystemLanguages getLocaleCountryCode',
    'Answer from the browser\'s languages (`navigator.language`, `navigator.languages`).',
    'answers from the browser\'s languages'),
  ...of('app')('different', 'requestSingleInstanceLock hasSingleInstanceLock releaseSingleInstanceLock',
    'One tab of the site is the instance. `requestSingleInstanceLock` answers `true` for it, and `false` for a later tab, which the first hears as ' +
    '`second-instance` with the later tab\'s `argv`, `cwd` and `additionalData`. A later tab that calls `app.quit()` shows that the app is open in ' +
    'another tab, with a button that quits there and takes over.',
    'one tab of the site is the instance'),
  ...of('app')('different', 'setAsDefaultProtocolClient removeAsDefaultProtocolClient', 'The person chooses which site opens a link. `setAsDefaultProtocolClient` asks them, after `ready`, after a click and for a scheme the manifest ' +
    'lists under `protocols`; it answers `true` only when the site already is the default, and else `false`. A call before `ready`, or with no click ' +
    'behind it, asks at the next click or key press. ' +
    '`removeAsDefaultProtocolClient` answers `false`.', 'the person chooses which site opens {0} links', { permission: 'protocols', level: 'partial', limit: 'To protect the person, who decides which site opens a link: the first call answers `false`, only schemes in the manifest work, and removing does nothing.', fix: 'rule' }),
  ...of('app')('different', 'isDefaultProtocolClient', 'The person chooses which site opens a link. `setAsDefaultProtocolClient` asks them, after `ready`, after a click and for a scheme the manifest ' +
    'lists under `protocols`; it answers `true` only when the site already is the default, and else `false`. A call before `ready`, or with no click ' +
    'behind it, asks at the next click or key press. ' +
    '`removeAsDefaultProtocolClient` answers `false`.', 'the person chooses which site opens {0} links', { permission: 'protocols' }),
  ...of('app')('different', 'commandLine.appendSwitch commandLine.appendArgument commandLine.removeSwitch commandLine', 'Kept and read back. `proxy-server`, `proxy-pac-url`, `proxy-auto-detect`, `proxy-bypass-list` and `no-proxy-server` give every session ' +
    'its proxy, as `session.setProxy` does; no other switch changes anything, and one that restricts traffic (`host-resolver-rules`, ' +
    '`force-webrtc-ip-handling-policy`, `ssl-version-min`) warns.', 'kept and read back; only the proxy switches act', { level: 'partial', limit: 'Apart from the proxy switches, a switch is only remembered: to protect other sites, no site may change how the browser runs.', fix: 'rule' }),
  ...of('app')('different', 'commandLine.hasSwitch commandLine.getSwitchValue', 'Kept and read back. `proxy-server`, `proxy-pac-url`, `proxy-auto-detect`, `proxy-bypass-list` and `no-proxy-server` give every session ' +
    'its proxy, as `session.setProxy` does; no other switch changes anything, and one that restricts traffic (`host-resolver-rules`, ' +
    '`force-webrtc-ip-handling-policy`, `ssl-version-min`) warns.', 'kept and read back; only the proxy switches act'),
  ...of('app')('different', 'userAgentFallback', 'Kept and read back. It goes on the requests Orivon\'s client sends for the app, after a ' +
    '`setUserAgent` of the page or its session; the requests the browser sends itself carry the browser\'s own.', 'kept; sent only on requests Orivon\'s client makes', { level: 'partial', limit: 'The value is sent only on the requests Orivon\'s own client sends for the app: every other request carries the browser\'s user agent.', fix: 'core' }),
  ...of('app')('different', 'disableHardwareAcceleration', 'Does nothing before `ready`, and throws after it as Electron\'s does: the ' +
    'browser decides how the tab is drawn.', 'does nothing', { level: 'partial', limit: 'Hardware acceleration cannot be turned off: it would change the browser for other sites too.', fix: 'rule' }),
  ...of('app')('works', 'enableSandbox', 'Every window, view and guest is then `sandbox: true`, so none is given Node whatever its ' +
    '`webPreferences` say. After `ready` it throws, as Electron\'s does.', ''),
  ...of('app')('different', 'getGPUFeatureStatus getAppMetrics', '`getGPUFeatureStatus` answers every feature as `enabled`, and `getAppMetrics` one ' +
    'process, the tab\'s, with no usage measured.', 'answers fixed values', { level: 'partial', limit: 'The answers are fixed or empty: every GPU feature reads as enabled, and no CPU or memory use is measured.', fix: 'core' }),
  ...of('app')('different', 'quit exit', 'Run as Electron\'s: `quit` asks `before-quit`, then each window in turn: its `close`, and the page\'s `beforeunload` (`will-prevent-unload`), ' +
    'either of which can stop the quit, the windows that had agreed closing all the same; then `closed`, `will-quit` and `quit`. `exit` ' +
    'asks nothing, ends a quit under way, and `quit` is emitted once. A tab cannot close itself, so it reloads into a screen that says the app has quit, where nothing of the app runs, with a ' +
    'button to open it again; after `relaunch`, it reloads into the app.', 'the tab shows that the app has quit'),
  ...of('app')('different', 'relaunch', 'Run as Electron\'s: `quit` asks `before-quit`, then each window in turn: its `close`, and the page\'s `beforeunload` (`will-prevent-unload`), ' +
    'either of which can stop the quit, the windows that had agreed closing all the same; then `closed`, `will-quit` and `quit`. `exit` ' +
    'asks nothing, ends a quit under way, and `quit` is emitted once. A tab cannot close itself, so it reloads into a screen that says the app has quit, where nothing of the app runs, with a ' +
    'button to open it again; after `relaunch`, it reloads into the app.', 'the tab shows that the app has quit', { level: 'partial', limit: '`args` and `execPath` are ignored: the app starts again as it was.', fix: 'core' }),
  ...of('app')('inert', 'setAppUserModelId setLoginItemSettings hide show addRecentDocument clearRecentDocuments', 'Do nothing: each sets up the desktop app, and a tab has none of it.' + ' Electron does no more on Linux, the platform reported here.', 'does nothing', { ...ELSEWHERE }),
  ...of('app')('inert', 'focus', 'Do nothing: each sets up the desktop app, and a tab has none of it.', 'does nothing', { limit: 'The app cannot bring itself to the front.', fix: 'core' }),
  ...of('app')('inert', 'setDesktopName', 'Do nothing: each sets up the desktop app, and a tab has none of it.', 'does nothing', { limit: 'The app cannot set its desktop file name.', fix: 'core' }),
  ...of('app')('inert', 'disableDomainBlockingFor3DAPIs', 'Do nothing: each sets up the desktop app, and a tab has none of it.', 'does nothing', { limit: 'The blocking of 3D graphics after a GPU crash stays on, to protect other sites and the person.', fix: 'rule' }),
  ...of('app')('different', 'showAboutPanel setAboutPanelOptions', '`showAboutPanel` draws a panel over the page with the app\'s name and version, or what ' +
    '`setAboutPanelOptions` gave: `applicationName`, `applicationVersion`, `copyright`, `credits` and `website`, as text. The icon and the other ' +
    'options are not drawn.', 'an About panel drawn in the page', { level: 'partial', limit: 'The about panel shows no icon and ignores the options other than name, version, copyright, credits and website.', fix: 'can' }),
  ...of('app')('inert', 'setUserTasks isAccessibilitySupportEnabled isEmojiPanelSupported', 'Do nothing and answer `false`: a tab has no task ' +
    'list, and a page cannot tell whether accessibility support is on.' + ' Electron does no more on Linux, the platform reported here.', 'does nothing and answers false', { returns: false, ...ELSEWHERE }),
  ...of('app')('different', 'setBadgeCount getBadgeCount badgeCount', 'The web\'s badge, on the app\'s tab and icon: 0 and no count take it ' +
    'away. Where the browser shows an app no badge, `setBadgeCount` answers `false` and the count stays 0.', 'the web\'s badge, where the browser shows it'),
  ...of('app')('inert', 'isUnityRunning', 'Answers `false`, as Electron did on a Linux desktop that is not Unity: a tab is in no desktop\'s ' +
    'launcher. Electron 44 has no such function; it is here for an app written for an older one.', 'always false', { returns: false, level: 'full' }),
  ...of('app')('inert', 'isHardwareAccelerationEnabled', 'Answers `true`.', 'always true', { returns: true, limit: 'Always answers `true`, whether or not the browser draws with the GPU.', fix: 'core' }),
  ...of('app')('inert', 'getRecentDocuments', 'Answers an empty list.' + ' Electron does no more on Linux, the platform reported here.', 'always empty', { returns: [], ...ELSEWHERE }),
  ...of('app')('inert', 'getLoginItemSettings', 'Answers that nothing opens the app at login.' + ' Electron does no more on Linux, the platform reported here.', 'never opens at login', { returns: { openAtLogin: false, wasOpenedAtLogin: false, status: 'not-registered', executableWillLaunchAtLogin: false, launchItems: [] }, ...ELSEWHERE }),
  ...of('app')('different', 'getFileIcon', 'Answers a drawn sheet with the file\'s extension on it, at 16, 32 or 48 pixels, not the desktop\'s ' +
    'icon.', 'a drawn icon', { level: 'partial', limit: 'Answers a drawn sheet with the extension on it, never the icon the desktop gives the file.', fix: 'core' }),
  ...of('app')('different', 'getGPUInfo', 'Answers one `gpuDevice` read from WebGL: the vendor and, where the renderer names it, the device id, and no ' +
    'driver. `complete` adds `auxAttributes` with the renderer\'s strings. Rejects, as Electron does with the GPU off, where the page has no WebGL.', 'reads the graphics card from WebGL', { level: 'partial', limit: 'Only the GPU\'s vendor and sometimes its device id are known: there is no driver information and never more than one device.', fix: 'core' }),
  ...of('app')('different', 'getAccessibilitySupportFeatures getApplicationNameForProtocol', 'Answer an empty list and `\'\'`: a page cannot ask the system.', 'answers empty', { level: 'partial', limit: 'Always empty: which programs open a link and which accessibility features are on cannot be asked.', fix: 'core' }),
  ...of('app')('works', 'getApplicationInfoForProtocol', 'Rejects with Electron\'s message, as Linux does for an address nothing handles.', ''),
  ...of('app')('different', 'resolveProxy', 'Is `session.defaultSession.resolveProxy`.', 'as session.resolveProxy', { level: 'partial', limit: 'Answers `DIRECT` unless the app set a proxy itself: the person\'s own proxy or tunnel is not told, to protect their identity.', fix: 'rule' }),
  ...of('app')('different', 'setProxy', 'What the page\'s own file names is fetched by the browser on the person\'s own route, so the ' +
    'app\'s proxy does not hide it. Is `session.defaultSession.setProxy`.', 'as session.setProxy', { level: 'security', limit: 'Requests the browser makes for the page\'s own files do not go through the app\'s proxy.', fix: 'core' }),
  ...of('app')('partial', 'importCertificate', 'Keeps a PKCS#12 file for the run and calls back with Electron\'s codes. `net.request`, `net.fetch` and ' +
    '`session.fetch` to another origin offer it through `select-client-certificate`, asked once for a host and port; Node\'s `tls` and `https` do not, ' +
    'as in Electron. A window\'s loads and its pages\' `fetch` do not use it, the event fires whether or not the server asks, and its `webContents` is `null`.', 'kept for the run, for the app\'s net requests', { limit: 'A client certificate is offered only on requests of `net` and `session.fetch`: a window\'s loads and its pages\' `fetch` do not use it.', fix: 'core' }),
  ...of('app')('inert', 'configureHostResolver', 'Does nothing: names are resolved by the browser, so a secure DNS server set here is not used. A ' +
    'console message says so.', 'does nothing: the browser resolves names', { level: 'security', limit: 'A secure DNS server or host resolver setting cannot be applied: it would change name lookups for other sites too.', fix: 'rule' }),
  ...of('app')('inert', 'setAccessibilitySupportEnabled setAccessibilitySupportFeatures', 'Do nothing: accessibility is the browser\'s, and it asks for a certificate password ' +
    'itself.' + ' Electron does no more on Linux, the platform reported here.', 'does nothing', { ...ELSEWHERE }),
  ...of('app')('inert', 'setClientCertRequestPasswordHandler', 'Do nothing: accessibility is the browser\'s, and it asks for a certificate password ' +
    'itself.', 'does nothing', { limit: 'The handler is never called: the browser asks for certificate passwords itself.', fix: 'core' }),
  ...of('app')('inert', 'configureWebAuthn getCurrentActivityType getJumpListSettings invalidateCurrentActivity isActive isHidden isInApplicationsFolder isSecureKeyboardEntryEnabled moveToApplicationsFolder resignCurrentActivity setActivationPolicy setJumpList setSecureKeyboardEntryEnabled setToastActivatorCLSID setUserActivity showEmojiPanel startAccessingSecurityScopedResource startAppShimServer stopAppShimServer updateCurrentActivity runningUnderARM64Translation toastActivatorCLSID', 'Reads `undefined`: Electron has it on macOS or Windows only, and so it reads on Linux.', 'undefined: Windows or macOS only', { ...ELSEWHERE }),
  ...of('app')('different', 'accessibilitySupportEnabled', 'Reads `false`, and setting it does nothing: accessibility support is the browser\'s.' + ' Electron does no more on Linux, the platform reported here.', 'always false', { ...ELSEWHERE }),
  ...of('app')('different', 'applicationMenu', 'Reads and sets the menu of `Menu.getApplicationMenu` and `Menu.setApplicationMenu`, drawn as they say.', 'as Menu.setApplicationMenu', { level: 'partial', limit: 'The menu has no bar until the app sets one, and keys the browser keeps for itself never reach its accelerators.', fix: 'core' })
]
