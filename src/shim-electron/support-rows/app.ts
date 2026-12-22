// The support rows of `app`.

import { LISTEN, of, type SupportRow } from '../support-row.ts'
import { EMITTER } from './shared.ts'

const NAME_AND_VERSION = 'Answer before `ready`. `getVersion` is the version in the manifest. `getName` is `productName` or `name` of the app\'s ' +
  '`package.json`, else the name in the manifest, until `setName` gives another. In a page with no main, each throws an error that names it ' +
  'until `whenReady()` has resolved.'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'The site\'s own details, its folders and the links it opens'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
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
    'hardware.', 'rejects by name'),
  ...of('app')('different', 'getAccessibilitySupportFeatures getApplicationNameForProtocol', 'Answer an empty list and `\'\'`: a page cannot ask the system.', 'answers empty'),
  ...of('app')('works', 'getApplicationInfoForProtocol', 'Rejects with Electron\'s message, as Linux does for an address nothing handles.', ''),
  ...of('app')('different', 'resolveProxy', 'Answers `DIRECT`: a page does not know the route its requests take.', 'always DIRECT'),
  ...of('app')('partial', 'setProxy', 'Is `session.defaultSession.setProxy`.', 'as session.setProxy'),
  ...of('app')('different', 'importCertificate', 'Calls back with `net::ERR_FAILED` (`-2`): a page adds no certificate.', 'always fails', { level: 'unsupported' }),
  ...of('app')('inert', 'configureHostResolver setAccessibilitySupportEnabled setAccessibilitySupportFeatures setClientCertRequestPasswordHandler', 'Do nothing: name resolution and accessibility are the browser\'s, and it asks for a certificate password ' +
    'itself.', 'does nothing'),
  ...of('app')('inert', 'configureWebAuthn getCurrentActivityType getJumpListSettings invalidateCurrentActivity isActive isHidden isInApplicationsFolder isSecureKeyboardEntryEnabled moveToApplicationsFolder resignCurrentActivity setActivationPolicy setJumpList setSecureKeyboardEntryEnabled setToastActivatorCLSID setUserActivity showEmojiPanel startAccessingSecurityScopedResource startAppShimServer stopAppShimServer updateCurrentActivity', 'Reads `undefined`: Electron has it on macOS or Windows only, and so it reads on Linux.', '', { level: 'full' })
]
