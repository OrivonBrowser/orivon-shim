// The members and exports that no other case covers: what Linux has of each, and what the safe ones answer.
const NAMES = {
  app: 'configureHostResolver configureWebAuthn getAccessibilitySupportFeatures getApplicationInfoForProtocol getApplicationNameForProtocol getCurrentActivityType getJumpListSettings importCertificate invalidateCurrentActivity isActive isHidden isInApplicationsFolder isSecureKeyboardEntryEnabled moveToApplicationsFolder resignCurrentActivity resolveProxy setAccessibilitySupportEnabled setAccessibilitySupportFeatures setActivationPolicy setClientCertRequestPasswordHandler setJumpList setProxy setSecureKeyboardEntryEnabled setToastActivatorCLSID setUserActivity showEmojiPanel startAccessingSecurityScopedResource startAppShimServer stopAppShimServer updateCurrentActivity',
  BrowserWindowStatic: 'fromBrowserView',
  window: 'addBrowserView addTabbedWindow blurWebView capturePage closeFilePreview focusOnWebView getAccentColor getBackgroundColor getMediaSourceId getNativeWindowHandle getRepresentedFilename getWindowButtonPosition hookWindowMessage invalidateShadow isHiddenInMissionControl isNormal isSnapped isWindowMessageHooked mergeAllWindows moveTabToNewWindow previewFile removeBrowserView selectNextTab selectPreviousTab setAccentColor setBrowserView setHiddenInMissionControl setShape setTopBrowserView setWindowButtonPosition showAllTabs showDefinitionForSelection toggleTabBar unhookAllWindowMessages unhookWindowMessage',
  webContents: 'addWorkSpace adjustSelection beginFrameSubscription capturePage centerSelection clone copyImageAt copyVideoFrameAt disableDeviceEmulation downloadURL enableDeviceEmulation endFrameSubscription executeJavaScriptInIsolatedWorld findInPage forcefullyCrashRenderer getAllSharedWorkers getBackgroundThrottling getDevToolsTitle getFrameRate getMediaSourceId getOrCreateDevToolsTargetId getOSProcessId getPrintersAsync getProcessId getType getWebRTCIPHandlingPolicy getWebRTCUDPPortRange getZoomMode insertText inspectElement inspectServiceWorker inspectSharedWorker inspectSharedWorkerById invalidate isCaretBrowsingEnabled isPainting isWaitingForResponse print printToPDF reloadIgnoringCache removeWorkSpace replace replaceMisspelling savePage saveVideoFrameAs scrollToBottom scrollToTop sendInputEvent sendToFrame setCaretBrowsingEnabled setDevToolsTitle setDevToolsWebContents setVisualZoomLevelLimits setWebRTCUDPPortRange setZoomMode showDefinitionForSelection startDrag startPainting stopFindInPage stopPainting takeHeapSnapshot',
  session: 'clearSharedDictionaryCache clearSharedDictionaryCacheForIsolationKey forceReloadProxyConfig getBlobData getCacheSize getSharedDictionaryInfo getSharedDictionaryUsageInfo listWordsInSpellCheckerDictionary loadExtension resolveHost resolveProxy'
}
const WHOLE = 'BrowserView ClipboardItem contentTracing ImageView inAppPurchase IpcMainServiceWorker netLog Notification parentPort pushNotifications sharedTexture ShareMenu systemPreferences TouchBar webFrameMain WebSocket webUtils'

const attempt = async (run) => {
  try {
    const value = await run()
    return value === undefined ? { undefined: true } : { value: Buffer.isBuffer(value) ? { buffer: value.length } : value }
  } catch (error) { return { threw: `${error.name}: ${String(error.message).slice(0, 120)}` } }
}
const types = (object, names) => Object.fromEntries(names.split(' ').map((name) => [name, typeof object[name]]))
const members = (value) => {
  if (value === undefined || value === null) return []
  const own = new Set()
  for (let at = typeof value === 'function' ? value.prototype : value; at && at !== Object.prototype; at = Object.getPrototypeOf(at)) {
    if (at.constructor && at.constructor.name === 'EventEmitter') break
    for (const name of Object.getOwnPropertyNames(at)) if (name !== 'constructor' && !name.startsWith('_')) own.add(name)
  }
  return [...own].sort()
}

module.exports = async (electron, { page, wait }) => {
  const { app, BrowserWindow, BrowserView, session, systemPreferences } = electron
  const window = await page('<!doctype html><title>names</title>')
  const contents = window.webContents
  const value = {
    types: {
      app: types(app, NAMES.app),
      BrowserWindowStatic: types(BrowserWindow, NAMES.BrowserWindowStatic),
      window: types(window, NAMES.window),
      webContents: types(contents, NAMES.webContents),
      session: types(session.defaultSession, NAMES.session)
    },
    exports: Object.fromEntries(WHOLE.split(' ').map((name) => [name, { type: typeof electron[name], members: members(electron[name]) }]))
  }
  value.answers = {
    'app.isActive': await attempt(() => app.isActive?.()),
    'app.isHidden': await attempt(() => app.isHidden?.()),
    'app.isInApplicationsFolder': await attempt(() => app.isInApplicationsFolder?.()),
    'app.getApplicationNameForProtocol': await attempt(() => app.getApplicationNameForProtocol('nosuchscheme://')),
    'app.getApplicationInfoForProtocol': await attempt(() => app.getApplicationInfoForProtocol?.('nosuchscheme://')),
    'app.resolveProxy': await attempt(() => app.resolveProxy('http://example.invalid/')),
    'app.getAccessibilitySupportFeatures': await attempt(() => app.getAccessibilitySupportFeatures?.()),
    'app.importCertificate': typeof app.importCertificate,
    'window.getBackgroundColor': await attempt(() => window.getBackgroundColor()),
    'window.isNormal': await attempt(() => window.isNormal()),
    'window.isSnapped': await attempt(() => window.isSnapped?.()),
    'window.getMediaSourceId': await attempt(() => window.getMediaSourceId().replace(/\d+/g, 'N')),
    'window.getNativeWindowHandle': await attempt(() => window.getNativeWindowHandle()),
    'window.getAccentColor': await attempt(() => window.getAccentColor?.()),
    'window.getRepresentedFilename': await attempt(() => window.getRepresentedFilename?.()),
    'window.isHiddenInMissionControl': await attempt(() => window.isHiddenInMissionControl?.()),
    'window.isWindowMessageHooked': await attempt(() => window.isWindowMessageHooked?.(1)),
    'window.getWindowButtonPosition': await attempt(() => window.getWindowButtonPosition?.()),
    'webContents.getType': await attempt(() => contents.getType()),
    'webContents.getZoomMode': await attempt(() => contents.getZoomMode?.()),
    'webContents.getFrameRate': await attempt(() => contents.getFrameRate()),
    'webContents.getBackgroundThrottling': await attempt(() => contents.getBackgroundThrottling?.()),
    'webContents.getWebRTCIPHandlingPolicy': await attempt(() => contents.getWebRTCIPHandlingPolicy()),
    'webContents.getWebRTCUDPPortRange': await attempt(() => contents.getWebRTCUDPPortRange()),
    'webContents.isCaretBrowsingEnabled': await attempt(() => contents.isCaretBrowsingEnabled?.()),
    'webContents.isPainting': await attempt(() => contents.isPainting()),
    'webContents.isWaitingForResponse': await attempt(() => contents.isWaitingForResponse()),
    'webContents.getOSProcessId': await attempt(() => typeof contents.getOSProcessId()),
    'webContents.getProcessId': await attempt(() => typeof contents.getProcessId()),
    'webContents.getDevToolsTitle': await attempt(() => contents.getDevToolsTitle()),
    'webContents.getMediaSourceId': await attempt(() => contents.getMediaSourceId(contents).replace(/\d+/g, 'N')),
    'session.getCacheSize': await attempt(async () => typeof await session.defaultSession.getCacheSize()),
    'session.resolveProxy': await attempt(() => session.defaultSession.resolveProxy('http://example.invalid/')),
    'session.getSharedDictionaryInfo': await attempt(() => session.defaultSession.getSharedDictionaryInfo?.({ frameOrigin: 'https://a.invalid', topFrameSite: 'https://a.invalid' })),
    'session.getSharedDictionaryUsageInfo': await attempt(() => session.defaultSession.getSharedDictionaryUsageInfo?.()),
    'session.listWordsInSpellCheckerDictionary': await attempt(() => session.defaultSession.listWordsInSpellCheckerDictionary()),
    'session.getBlobData': await attempt(() => session.defaultSession.getBlobData('nosuchblob')),
    'session.forceReloadProxyConfig': await attempt(() => session.defaultSession.forceReloadProxyConfig())
  }
  if (systemPreferences) {
    value.systemPreferences = {
      animation: await attempt(() => systemPreferences.getAnimationSettings()),
      accent: await attempt(async () => typeof await systemPreferences.getAccentColor?.()),
      color: await attempt(() => systemPreferences.getColor?.('window')),
      mediaStatus: await attempt(() => systemPreferences.getMediaAccessStatus?.('camera')),
      dark: await attempt(() => systemPreferences.isDarkMode?.()),
      userDefault: await attempt(() => systemPreferences.getUserDefault?.('x', 'string')),
      swipe: await attempt(() => systemPreferences.isSwipeTrackingFromScrollEventsEnabled?.()),
      askAccess: await attempt(() => typeof systemPreferences.askForMediaAccess),
      trusted: await attempt(() => systemPreferences.isTrustedAccessibilityClient?.(false))
    }
  }
  // A BrowserView: how a window holds it.
  if (BrowserView) {
    const a = new BrowserView()
    const b = new BrowserView()
    const bare = new BrowserWindow({ show: false, width: 400, height: 300 })
    const ids = () => bare.getBrowserViews().map((view) => view === a ? 'a' : view === b ? 'b' : '?')
    const seen = { isBrowserView: typeof a.webContents.getType === 'function' ? a.webContents.getType() : null, before: ids(), getBefore: bare.getBrowserView() }
    bare.addBrowserView(a)
    bare.addBrowserView(b)
    seen.two = ids()
    seen.getTwo = await attempt(() => bare.getBrowserView() === a ? 'a' : 'b')
    bare.setTopBrowserView(a)
    seen.topA = ids()
    seen.fromView = BrowserWindow.fromBrowserView(a) === bare
    bare.removeBrowserView(a)
    seen.removed = ids()
    seen.fromRemoved = BrowserWindow.fromBrowserView(a)
    bare.setBrowserView(a)
    seen.set = ids()
    seen.getSet = bare.getBrowserView() === a
    bare.setBrowserView(null)
    seen.cleared = ids()
    seen.getCleared = bare.getBrowserView()
    a.setBounds({ x: 10, y: 20, width: 100, height: 100 })
    seen.bounds = a.getBounds()
    const [width, height] = bare.getContentSize()
    bare.setBrowserView(a)
    a.setAutoResize({ width: true, height: true, horizontal: false, vertical: false })
    bare.setContentSize(width + 50, height + 40)
    await wait(300)
    seen.resized = a.getBounds()
    a.setAutoResize({ horizontal: true, vertical: true })
    bare.setContentSize((width + 50) * 2, (height + 40) * 2)
    await wait(300)
    seen.proportional = a.getBounds()
    seen.fromViewStatic = await attempt(() => BrowserView.fromWebContents?.(a.webContents) === a)
    seen.all = await attempt(() => BrowserView.getAllViews?.().length)
    value.browserView = seen
    bare.destroy()
  }
  return value
}
