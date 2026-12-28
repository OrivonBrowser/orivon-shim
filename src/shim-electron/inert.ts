// The layer that makes the support rows true where no file built the member.
//
// `withRows` wraps the module factories `factories.ts` lists. It calls each, then reads `SUPPORT_ROWS`: a row that
// says a member does nothing, rejects or throws is given that member, on the object its `api` and `kind` name. The
// export itself for a static row; for an instance row the prototype of the class, of a `webContents`, or of the
// default session, which every session of the module shares, so a partition's has it too; a member of a member
// (`session.cookies.set`) goes on the default session's own object. A member a file built always wins, so a row never
// changes what works, and a row that says `works`, `partial` or `different` installs nothing: it describes what a file
// built. An export no file builds, and a row names a member of, is made here: an object, an emitter when a row names
// its `on`, whose other members throw by name. A row of an export itself (`BrowserWindow`, `Tray`) installs nothing
// either, but one: where the row says the export throws and no file builds it, the export is made here so that every
// function of it throws by name for the row's reason, and so does calling or constructing it where Electron's is a
// class or a function. A member is given by plain assignment, so an app may replace it as it may any member.
//
// Then the rule of `UNLISTED` in `support-rows.ts`, for the members no row names. An object that refuses unknown
// names itself (`refusingProxy`) already throws by name for them; a class does not, and neither knows which of
// Electron's functions answer a promise. `ELECTRON_FUNCTIONS` lists those names, and each one still missing is given
// a function that throws by name, or rejects by name for a name marked `*`.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import EXPORT_DATA from './generated/electron-exports.json'
import type { ElectronExports, ModuleFactory } from './seams.js'
import { SUPPORT_ROWS, levelOf, type SupportRow, type SupportValue } from './support-rows.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

/** Functions of Electron by the export that has them: `names` separated by spaces, one that answers a promise marked `*`. */
export type ElectronFunctions = ReadonlyArray<{ readonly owner: string, readonly kind: SupportRow['kind'], readonly names: string }>

/**
 * The functions of Electron 44 on the objects that do not refuse unknown names themselves (`app`, a window, a
 * `webContents`), and the ones that answer a promise on the session, which does.
 */
export const ELECTRON_FUNCTIONS: ElectronFunctions = [
  {
    owner: 'app',
    kind: 'static',
    names: 'addRecentDocument clearRecentDocuments configureHostResolver configureWebAuthn disableDomainBlockingFor3DAPIs disableHardwareAcceleration ' +
      'enableSandbox exit focus getAccessibilitySupportFeatures getApplicationInfoForProtocol* getApplicationNameForProtocol getAppMetrics getAppPath ' +
      'getBadgeCount getCurrentActivityType getFileIcon* getGPUFeatureStatus getGPUInfo* getJumpListSettings getLocale getLocaleCountryCode ' +
      'getLoginItemSettings getName getPath getPreferredSystemLanguages getRecentDocuments getSystemLocale getVersion hasSingleInstanceLock hide ' +
      'importCertificate invalidateCurrentActivity isAccessibilitySupportEnabled isActive isDefaultProtocolClient isEmojiPanelSupported ' +
      'isHardwareAccelerationEnabled isHidden isInApplicationsFolder isReady isSecureKeyboardEntryEnabled moveToApplicationsFolder quit relaunch ' +
      'releaseSingleInstanceLock removeAsDefaultProtocolClient requestSingleInstanceLock resignCurrentActivity resolveProxy* setAboutPanelOptions ' +
      'setAccessibilitySupportEnabled setAccessibilitySupportFeatures setActivationPolicy setAppLogsPath setAppUserModelId setAsDefaultProtocolClient ' +
      'setBadgeCount setClientCertRequestPasswordHandler setDesktopName setJumpList setLoginItemSettings setName setPath setProxy* ' +
      'setSecureKeyboardEntryEnabled setToastActivatorCLSID setUserActivity setUserTasks show showAboutPanel showEmojiPanel ' +
      'startAccessingSecurityScopedResource startAppShimServer stopAppShimServer updateCurrentActivity whenReady*'
  },
  { owner: 'BrowserWindow', kind: 'static', names: 'fromBrowserView fromId fromWebContents getAllWindows getFocusedWindow' },
  {
    owner: 'BrowserWindow',
    kind: 'instance',
    names: 'addBrowserView addTabbedWindow blur blurWebView capturePage* center close closeFilePreview destroy flashFrame focus focusOnWebView getAccentColor ' +
      'getBackgroundColor getBounds getBrowserView getBrowserViews getChildWindows getContentBounds getContentSize getMaximumSize getMediaSourceId ' +
      'getMinimumSize getNativeWindowHandle getNormalBounds getOpacity getParentWindow getPosition getRepresentedFilename getSize getTitle ' +
      'getWindowButtonPosition hasShadow hide hookWindowMessage invalidateShadow isAlwaysOnTop isClosable isContentProtected isDestroyed isDocumentEdited ' +
      'isEnabled isFocusable isFocused isFullScreen isFullScreenable isHiddenInMissionControl isKiosk isMaximizable isMaximized isMenuBarAutoHide ' +
      'isMenuBarVisible isMinimizable isMinimized isModal isMovable isNormal isResizable isSimpleFullScreen isSnapped isTabletMode isVisible ' +
      'isVisibleOnAllWorkspaces isWindowMessageHooked loadFile* loadURL* maximize mergeAllWindows minimize moveAbove moveTabToNewWindow moveTop ' +
      'previewFile reload removeBrowserView removeMenu restore selectNextTab selectPreviousTab setAccentColor setAlwaysOnTop setAppDetails setAspectRatio ' +
      'setAutoHideCursor setAutoHideMenuBar setBackgroundColor setBackgroundMaterial setBounds setBrowserView setClosable setContentBounds ' +
      'setContentProtection setContentSize setDocumentEdited setEnabled setFocusable setFullScreen setFullScreenable setHasShadow ' +
      'setHiddenInMissionControl setIcon setIgnoreMouseEvents setKiosk setMaximizable setMaximumSize setMenu setMenuBarVisibility setMinimizable ' +
      'setMinimumSize setMovable setOpacity setOverlayIcon setParentWindow setPosition setProgressBar setRepresentedFilename setResizable setShape ' +
      'setSheetOffset setSimpleFullScreen setSize setSkipTaskbar setThumbarButtons setThumbnailClip setThumbnailToolTip setTitle setTitleBarOverlay ' +
      'setTopBrowserView setTouchBar setVibrancy setVisibleOnAllWorkspaces setWindowButtonPosition setWindowButtonVisibility show showAllTabs ' +
      'showDefinitionForSelection showInactive toggleTabBar unhookAllWindowMessages unhookWindowMessage unmaximize'
  },
  {
    owner: 'webContents',
    kind: 'instance',
    names: 'addWorkSpace adjustSelection beginFrameSubscription canGoBack canGoForward canGoToOffset capturePage* centerSelection clearHistory clone close ' +
      'closeDevTools copy copyImageAt copyVideoFrameAt cut delete disableDeviceEmulation downloadURL enableDeviceEmulation endFrameSubscription ' +
      'executeJavaScript* executeJavaScriptInIsolatedWorld* findInPage focus forcefullyCrashRenderer getAllSharedWorkers getBackgroundThrottling ' +
      'getDevToolsTitle getFrameRate getMediaSourceId getOrCreateDevToolsTargetId getOSProcessId getPrintersAsync* getProcessId getTitle getType getURL ' +
      'getUserAgent getWebRTCIPHandlingPolicy getWebRTCUDPPortRange getZoomFactor getZoomLevel getZoomMode goBack goForward goToIndex goToOffset ' +
      'insertCSS* insertText* inspectElement inspectServiceWorker inspectSharedWorker inspectSharedWorkerById invalidate isAudioMuted isBeingCaptured ' +
      'isCaretBrowsingEnabled isCrashed isCurrentlyAudible isDestroyed isDevToolsFocused isDevToolsOpened isFocused isLoading isLoadingMainFrame ' +
      'isOffscreen isPainting isWaitingForResponse loadFile* loadURL* openDevTools paste pasteAndMatchStyle postMessage print printToPDF* redo reload ' +
      'reloadIgnoringCache removeInsertedCSS* removeWorkSpace replace replaceMisspelling savePage* saveVideoFrameAs scrollToBottom scrollToTop selectAll ' +
      'send sendInputEvent sendToFrame setAudioMuted setBackgroundThrottling setCaretBrowsingEnabled setDevToolsTitle setDevToolsWebContents setFrameRate ' +
      'setIgnoreMenuShortcuts setImageAnimationPolicy setUserAgent setVisualZoomLevelLimits* setWebRTCIPHandlingPolicy setWebRTCUDPPortRange ' +
      'setWindowOpenHandler setZoomFactor setZoomLevel setZoomMode showDefinitionForSelection startDrag startPainting stop stopFindInPage stopPainting ' +
      'takeHeapSnapshot* toggleDevTools undo unselect'
  },
  {
    owner: 'session',
    kind: 'instance',
    names: 'clearAuthCache* clearCache* clearCodeCaches* clearData* clearHostResolverCache* clearSharedDictionaryCache* ' +
      'clearSharedDictionaryCacheForIsolationKey* clearStorageData* closeAllConnections* fetch* forceReloadProxyConfig* getBlobData* getCacheSize* ' +
      'getSharedDictionaryInfo* getSharedDictionaryUsageInfo* listWordsInSpellCheckerDictionary* loadExtension* resolveHost* resolveProxy* setProxy*'
  }
]

/** The exports of Electron that are objects: any other is a class or a function, which can be called. */
const OBJECT_EXPORTS: ReadonlySet<string> = new Set(EXPORT_DATA.exports.filter((each) => each.type === 'module').map((each) => each.name))

type Holder = Record<string, unknown>

const isHolder = (value: unknown): value is Holder => (typeof value === 'object' && value !== null) || typeof value === 'function'

/** A function that reads as the member it stands for. */
function named<F extends (...args: never[]) => unknown> (name: string, member: F): F {
  Object.defineProperty(member, 'name', { value: name, configurable: true })
  return member
}

/** A copy of what an inert member answers, so no caller changes what the next one gets. */
const copyOf = (value: SupportValue | undefined): unknown => typeof value === 'object' && value !== null ? JSON.parse(JSON.stringify(value)) : value

/** The error of a member whose row says it rejects or throws: it names the member and says why, in the row's own words. */
function refuseByRow ({ api, note }: SupportRow): Error {
  const why = note.replace(/^(?:Throws?|Rejects?) [^:.]*[:.]\s*/, '')
  return refuse(api, 'desktop-shell', `${api} is not supported in an Orivon tab${why === '' ? '.' : `: ${why}`}`)
}

/** The error of a function of Electron no row names. */
const refuseUnlisted = (api: string): Error => notConsidered(api)

/** An export whose own row says it throws: an object for one of Electron's objects, a function for any other, and every member a function that throws. */
function throwingExport (row: SupportRow): unknown {
  const callable = named(row.api, function (): never { throw refuseByRow(row) })
  return refusingProxy(OBJECT_EXPORTS.has(row.api) ? {} : callable, (member) => refuseByRow({ ...row, api: `${row.api}.${member}` }), 'any')
}

/**
 * An inert member whose row is filed under security: it is given a protection, which would not hold, so the first
 * call that asks for one says so in the console. `null`, nothing and `'default'` ask for none.
 */
function unheld (row: SupportRow): (value?: unknown) => unknown {
  let said = false
  return (value) => {
    if (!said && value !== undefined && value !== null && value !== 'default') {
      said = true
      console.warn(`(electron) ${row.api} changes nothing in an Orivon tab: ${row.report}.`)
    }
    return copyOf(row.returns)
  }
}

/** The member a row describes, for a row that says it does nothing, rejects or throws. */
function memberOf (row: SupportRow, name: string): unknown {
  if (row.behaviour === 'inert') return named(name, levelOf(row) === 'security' ? unheld(row) : () => copyOf(row.returns))
  if (row.behaviour === 'rejects') return named(name, async () => { throw refuseByRow(row) })
  return named(name, () => { throw refuseByRow(row) })
}

/**
 * Whether `standIn`, which an object that refuses unknown names answered for a name it lacks, refuses with a reason
 * of its own. A row that says the member throws leaves such a refusal in place, and replaces one that only says
 * nobody has considered the member.
 */
function refusesForAReason (standIn: unknown): boolean {
  if (typeof standIn !== 'function') return false
  try {
    (standIn as () => unknown)()
  } catch (error) {
    return (error as { reason?: unknown } | null)?.reason !== 'unimplemented'
  }
  return true
}

/**
 * Where an instance row of the `session` module `module` puts its member: on the prototype of its default session,
 * which every session of the module shares, or, for a member of a member (`nested`), on the default session itself,
 * whose `cookies` and `webRequest` are its own. A default session that is a plain object holds both itself.
 */
function sessionHolder (module: unknown, nested: boolean): Holder | undefined {
  const one = isHolder(module) ? module.defaultSession : undefined
  if (!isHolder(one)) return undefined
  const shared: unknown = Object.getPrototypeOf(one)
  return nested || !isHolder(shared) || shared === Object.prototype ? one : shared
}

/**
 * One factory over `modules`: what they give, in order, a later one replacing an earlier one of the same name, with
 * every row of `rows` and every name of `functions` made true of it as the comment at the top of this file says.
 */
export function withRows (modules: readonly ModuleFactory[], rows: readonly SupportRow[] = SUPPORT_ROWS, functions: ElectronFunctions = ELECTRON_FUNCTIONS): ModuleFactory {
  return (parts): ElectronExports => {
    const given: Holder = {}
    for (const module of modules) Object.assign(given, module(parts))
    const built: Holder = { app: parts.app.app, ipcMain: parts.ipc.ipcMain, ipcRenderer: parts.windows.ipcRenderer, BrowserWindow: parts.windows.BrowserWindow, BaseWindow: parts.windows.BaseWindow, ...given }

    // The exports no file builds that a row names a member of. Each is wrapped once its rows are in, so the rows' members are its own.
    const made: Holder = {}
    for (const { api, kind } of rows) {
      const [owner = '', member] = api.split('.')
      if (member === undefined || kind !== 'static' || owner in built) continue
      made[owner] = rows.some((row) => row.api === `${owner}.on`) ? new EventEmitter() : {}
      built[owner] = made[owner]
    }

    /** The object the members of `owner` are read off; `nested` for the first object of a member of a member. */
    const holderOf = (owner: string, kind: SupportRow['kind'], nested = false): Holder | undefined => {
      const value = built[owner]
      if (kind === 'static') return isHolder(value) ? value : undefined
      if (owner === 'webContents') return Object.getPrototypeOf(parts.windows.tab) as Holder
      if (owner === 'session') return sessionHolder(value, nested)
      const instance = typeof value === 'function' ? value.prototype as unknown : undefined
      return isHolder(instance) ? instance : undefined
    }

    for (const row of rows) {
      if (row.behaviour !== 'inert' && row.behaviour !== 'rejects' && row.behaviour !== 'throws') continue
      const [owner = '', ...path] = row.api.split('.')
      const name = path.pop()
      let holder = holderOf(owner, row.kind, path.length > 0)
      // A member of a member (`session.cookies.set`): each object on the way is made where nothing built it.
      for (const segment of path) {
        if (holder === undefined) break
        if (!(segment in holder)) holder[segment] = {}
        const next = holder[segment]
        holder = isHolder(next) ? next : undefined
      }
      if (holder === undefined || name === undefined || name in holder) continue
      if (row.behaviour === 'throws' && refusesForAReason(holder[name])) continue
      holder[name] = memberOf(row, name)
    }

    for (const { owner, kind, names } of functions) {
      const holder = holderOf(owner, kind)
      if (holder === undefined) continue
      for (const entry of names.split(' ')) {
        const promise = entry.endsWith('*')
        const name = promise ? entry.slice(0, -1) : entry
        // A holder that refuses unknown names itself already throws by name; only a promise is missing from its answer.
        if (name in holder || (!promise && typeof holder[name] === 'function')) continue
        const api = `${owner}.${name}`
        holder[name] = named(name, promise ? async () => { throw refuseUnlisted(api) } : () => { throw refuseUnlisted(api) })
      }
    }

    for (const [name, module] of Object.entries(made)) given[name] = refusingProxy(module as object, (member) => notConsidered(`${name}.${member}`), REFUSED_MEMBERS[name] ?? [])
    for (const row of rows) if (row.behaviour === 'throws' && !row.api.includes('.') && !(row.api in built)) given[row.api] = throwingExport(row)
    return given
  }
}
