// What each member electron.d.ts declares on the window, menu, tray, image, download, request, message and
// platform objects reads on Linux: `undefined` for one Linux has not, else its type. The classes are asked for
// their statics and a live object of each for the rest.
const DECLARED = {'AutoUpdater': {'static': [], 'instance': ['checkForUpdates', 'getFeedURL', 'quitAndInstall', 'setFeedURL']}, 'BaseWindow': {'static': ['clearPersistedState', 'fromId', 'getAllWindows', 'getFocusedWindow'], 'instance': ['addTabbedWindow', 'blur', 'center', 'close', 'closeFilePreview', 'destroy', 'flashFrame', 'focus', 'getAccentColor', 'getBackgroundColor', 'getBounds', 'getChildWindows', 'getContentBounds', 'getContentSize', 'getContentView', 'getMaximumSize', 'getMediaSourceId', 'getMinimumSize', 'getNativeWindowHandle', 'getNormalBounds', 'getOpacity', 'getParentWindow', 'getPosition', 'getRepresentedFilename', 'getSize', 'getTitle', 'getWindowButtonPosition', 'hasShadow', 'hide', 'hookWindowMessage', 'invalidateShadow', 'isAlwaysOnTop', 'isClosable', 'isContentProtected', 'isDestroyed', 'isDocumentEdited', 'isEnabled', 'isFocusable', 'isFocused', 'isFullScreen', 'isFullScreenable', 'isHiddenInMissionControl', 'isKiosk', 'isMaximizable', 'isMaximized', 'isMenuBarAutoHide', 'isMenuBarVisible', 'isMinimizable', 'isMinimized', 'isModal', 'isMovable', 'isNormal', 'isResizable', 'isSimpleFullScreen', 'isSnapped', 'isTabletMode', 'isVisible', 'isVisibleOnAllWorkspaces', 'isWindowMessageHooked', 'maximize', 'mergeAllWindows', 'minimize', 'moveAbove', 'moveTabToNewWindow', 'moveTop', 'previewFile', 'removeMenu', 'restore', 'selectNextTab', 'selectPreviousTab', 'setAccentColor', 'setAlwaysOnTop', 'setAppDetails', 'setAspectRatio', 'setAutoHideCursor', 'setAutoHideMenuBar', 'setBackgroundColor', 'setBackgroundMaterial', 'setBounds', 'setClosable', 'setContentBounds', 'setContentProtection', 'setContentSize', 'setContentView', 'setDocumentEdited', 'setEnabled', 'setFocusable', 'setFullScreen', 'setFullScreenable', 'setHasShadow', 'setHiddenInMissionControl', 'setIcon', 'setIgnoreMouseEvents', 'setKiosk', 'setMaximizable', 'setMaximumSize', 'setMenu', 'setMenuBarVisibility', 'setMinimizable', 'setMinimumSize', 'setMovable', 'setOpacity', 'setOverlayIcon', 'setParentWindow', 'setPosition', 'setProgressBar', 'setRepresentedFilename', 'setResizable', 'setShape', 'setSheetOffset', 'setSimpleFullScreen', 'setSize', 'setSkipTaskbar', 'setThumbarButtons', 'setThumbnailClip', 'setThumbnailToolTip', 'setTitle', 'setTitleBarOverlay', 'setTouchBar', 'setVibrancy', 'setVisibleOnAllWorkspaces', 'setWindowButtonPosition', 'setWindowButtonVisibility', 'show', 'showAllTabs', 'showInactive', 'toggleTabBar', 'unhookAllWindowMessages', 'unhookWindowMessage', 'unmaximize', 'accessibleTitle', 'autoHideMenuBar', 'closable', 'contentView', 'documentEdited', 'excludedFromShownWindowsMenu', 'focusable', 'fullScreen', 'fullScreenable', 'id', 'kiosk', 'maximizable', 'menuBarVisible', 'minimizable', 'movable', 'representedFilename', 'resizable', 'shadow', 'simpleFullScreen', 'snapped', 'tabbingIdentifier', 'title', 'visibleOnAllWorkspaces']}, 'BrowserWindow': {'static': ['fromBrowserView', 'fromId', 'fromWebContents', 'getAllWindows', 'getFocusedWindow'], 'instance': ['addBrowserView', 'addTabbedWindow', 'blur', 'blurWebView', 'capturePage', 'center', 'close', 'closeFilePreview', 'destroy', 'flashFrame', 'focus', 'focusOnWebView', 'getAccentColor', 'getBackgroundColor', 'getBounds', 'getBrowserView', 'getBrowserViews', 'getChildWindows', 'getContentBounds', 'getContentSize', 'getMaximumSize', 'getMediaSourceId', 'getMinimumSize', 'getNativeWindowHandle', 'getNormalBounds', 'getOpacity', 'getParentWindow', 'getPosition', 'getRepresentedFilename', 'getSize', 'getTitle', 'getWindowButtonPosition', 'hasShadow', 'hide', 'hookWindowMessage', 'invalidateShadow', 'isAlwaysOnTop', 'isClosable', 'isContentProtected', 'isDestroyed', 'isDocumentEdited', 'isEnabled', 'isFocusable', 'isFocused', 'isFullScreen', 'isFullScreenable', 'isHiddenInMissionControl', 'isKiosk', 'isMaximizable', 'isMaximized', 'isMenuBarAutoHide', 'isMenuBarVisible', 'isMinimizable', 'isMinimized', 'isModal', 'isMovable', 'isNormal', 'isResizable', 'isSimpleFullScreen', 'isSnapped', 'isTabletMode', 'isVisible', 'isVisibleOnAllWorkspaces', 'isWindowMessageHooked', 'loadFile', 'loadURL', 'maximize', 'mergeAllWindows', 'minimize', 'moveAbove', 'moveTabToNewWindow', 'moveTop', 'previewFile', 'reload', 'removeBrowserView', 'removeMenu', 'restore', 'selectNextTab', 'selectPreviousTab', 'setAccentColor', 'setAlwaysOnTop', 'setAppDetails', 'setAspectRatio', 'setAutoHideCursor', 'setAutoHideMenuBar', 'setBackgroundColor', 'setBackgroundMaterial', 'setBounds', 'setBrowserView', 'setClosable', 'setContentBounds', 'setContentProtection', 'setContentSize', 'setDocumentEdited', 'setEnabled', 'setFocusable', 'setFullScreen', 'setFullScreenable', 'setHasShadow', 'setHiddenInMissionControl', 'setIcon', 'setIgnoreMouseEvents', 'setKiosk', 'setMaximizable', 'setMaximumSize', 'setMenu', 'setMenuBarVisibility', 'setMinimizable', 'setMinimumSize', 'setMovable', 'setOpacity', 'setOverlayIcon', 'setParentWindow', 'setPosition', 'setProgressBar', 'setRepresentedFilename', 'setResizable', 'setShape', 'setSheetOffset', 'setSimpleFullScreen', 'setSize', 'setSkipTaskbar', 'setThumbarButtons', 'setThumbnailClip', 'setThumbnailToolTip', 'setTitle', 'setTitleBarOverlay', 'setTopBrowserView', 'setTouchBar', 'setVibrancy', 'setVisibleOnAllWorkspaces', 'setWindowButtonPosition', 'setWindowButtonVisibility', 'show', 'showAllTabs', 'showDefinitionForSelection', 'showInactive', 'toggleTabBar', 'unhookAllWindowMessages', 'unhookWindowMessage', 'unmaximize', 'accessibleTitle', 'autoHideMenuBar', 'closable', 'documentEdited', 'excludedFromShownWindowsMenu', 'focusable', 'fullScreen', 'fullScreenable', 'id', 'kiosk', 'maximizable', 'menuBarVisible', 'minimizable', 'movable', 'representedFilename', 'resizable', 'shadow', 'simpleFullScreen', 'snapped', 'tabbingIdentifier', 'title', 'visibleOnAllWorkspaces', 'webContents']}, 'ClientRequest': {'static': [], 'instance': ['abort', 'end', 'followRedirect', 'getHeader', 'getUploadProgress', 'removeHeader', 'setHeader', 'write', 'chunkedEncoding']}, 'Dock': {'static': [], 'instance': ['bounce', 'cancelBounce', 'downloadFinished', 'getBadge', 'getMenu', 'hide', 'isVisible', 'setBadge', 'setIcon', 'setMenu', 'show']}, 'DownloadItem': {'static': [], 'instance': ['cancel', 'canResume', 'getContentDisposition', 'getCurrentBytesPerSecond', 'getEndTime', 'getETag', 'getFilename', 'getInitiatorOrigin', 'getLastModifiedTime', 'getMimeType', 'getPercentComplete', 'getReceivedBytes', 'getSaveDialogOptions', 'getSavePath', 'getStartTime', 'getState', 'getTotalBytes', 'getURL', 'getURLChain', 'hasUserGesture', 'isPaused', 'pause', 'resume', 'setSaveDialogOptions', 'setSavePath', 'savePath']}, 'ImageView': {'static': [], 'instance': ['setImage']}, 'InAppPurchase': {'static': [], 'instance': ['canMakePayments', 'finishAllTransactions', 'finishTransactionByDate', 'getProducts', 'getReceiptURL', 'purchaseProduct', 'restoreCompletedTransactions']}, 'IncomingMessage': {'static': [], 'instance': ['headers', 'httpVersion', 'httpVersionMajor', 'httpVersionMinor', 'rawHeaders', 'statusCode', 'statusMessage']}, 'Menu': {'static': ['buildFromTemplate', 'getApplicationMenu', 'sendActionToFirstResponder', 'setApplicationMenu'], 'instance': ['append', 'closePopup', 'getMenuItemById', 'insert', 'popup', 'items']}, 'MenuItem': {'static': [], 'instance': ['accelerator', 'accessibilityLabel', 'badge', 'checked', 'click', 'commandId', 'enabled', 'icon', 'id', 'label', 'menu', 'registerAccelerator', 'role', 'sharingItem', 'sublabel', 'submenu', 'toolTip', 'type', 'userAccelerator', 'visible']}, 'MessageChannelMain': {'static': [], 'instance': ['port1', 'port2']}, 'MessagePortMain': {'static': [], 'instance': ['close', 'postMessage', 'start']}, 'NativeImage': {'static': ['createEmpty', 'createFromBitmap', 'createFromBuffer', 'createFromDataURL', 'createFromNamedImage', 'createFromPath', 'createMenuSymbol', 'createThumbnailFromPath'], 'instance': ['addRepresentation', 'crop', 'getAspectRatio', 'getBitmap', 'getNativeHandle', 'getScaleFactors', 'getSize', 'isEmpty', 'isTemplateImage', 'resize', 'setTemplateImage', 'toBitmap', 'toDataURL', 'toJPEG', 'toPNG', 'isMacTemplateImage']}, 'NativeTheme': {'static': [], 'instance': ['inForcedColorsMode', 'prefersReducedTransparency', 'shouldDifferentiateWithoutColor', 'shouldUseDarkColors', 'shouldUseDarkColorsForSystemIntegratedUI', 'shouldUseHighContrastColors', 'shouldUseInvertedColorScheme', 'themeSource']}, 'Notification': {'static': ['getHistory', 'handleActivation', 'isSupported', 'remove', 'removeAll', 'removeGroup'], 'instance': ['close', 'show', 'actions', 'body', 'closeButtonText', 'groupId', 'groupTitle', 'hasReply', 'id', 'replyPlaceholder', 'silent', 'sound', 'subtitle', 'timeoutType', 'title', 'toastXml', 'urgency']}, 'PowerMonitor': {'static': [], 'instance': ['getCurrentThermalState', 'getSystemIdleState', 'getSystemIdleTime', 'isOnBatteryPower', 'onBatteryPower']}, 'PushNotifications': {'static': [], 'instance': ['registerForAPNSNotifications', 'unregisterForAPNSNotifications']}, 'Screen': {'static': [], 'instance': ['dipToScreenPoint', 'dipToScreenRect', 'getAllDisplays', 'getCursorScreenPoint', 'getDisplayMatching', 'getDisplayNearestPoint', 'getPrimaryDisplay', 'screenToDipPoint', 'screenToDipRect']}, 'ShareMenu': {'static': [], 'instance': ['closePopup', 'popup']}, 'SystemPreferences': {'static': [], 'instance': ['askForMediaAccess', 'canPromptTouchID', 'getAccentColor', 'getAnimationSettings', 'getColor', 'getEffectiveAppearance', 'getMediaAccessStatus', 'getSystemColor', 'getUserDefault', 'isSwipeTrackingFromScrollEventsEnabled', 'isTrustedAccessibilityClient', 'postLocalNotification', 'postNotification', 'postWorkspaceNotification', 'promptTouchID', 'registerDefaults', 'removeUserDefault', 'setUserDefault', 'subscribeLocalNotification', 'subscribeNotification', 'subscribeWorkspaceNotification', 'unsubscribeLocalNotification', 'unsubscribeNotification', 'unsubscribeWorkspaceNotification', 'accessibilityDisplayShouldReduceTransparency', 'effectiveAppearance']}, 'TouchBar': {'static': ['TouchBarButton', 'TouchBarColorPicker', 'TouchBarGroup', 'TouchBarLabel', 'TouchBarOtherItemsProxy', 'TouchBarPopover', 'TouchBarScrubber', 'TouchBarSegmentedControl', 'TouchBarSlider', 'TouchBarSpacer'], 'instance': ['escapeItem']}, 'Tray': {'static': [], 'instance': ['closeContextMenu', 'destroy', 'displayBalloon', 'focus', 'getBounds', 'getGUID', 'getIgnoreDoubleClickEvents', 'getTitle', 'isDestroyed', 'popUpContextMenu', 'removeBalloon', 'setContextMenu', 'setIgnoreDoubleClickEvents', 'setImage', 'setPressedImage', 'setTitle', 'setToolTip']}, 'UtilityProcess': {'static': ['fork'], 'instance': ['kill', 'postMessage', 'pid', 'stderr', 'stdout']}, 'View': {'static': [], 'instance': ['addChildView', 'getBounds', 'getVisible', 'removeChildView', 'setBackgroundBlur', 'setBackgroundColor', 'setBorderRadius', 'setBounds', 'setVisible', 'children']}, 'WebContentsView': {'static': [], 'instance': ['webContents']}}

module.exports = async (electron, { wait }) => {
  const { app, BaseWindow, BrowserWindow, View, WebContentsView, ImageView, Menu, MenuItem, Tray, TouchBar, ShareMenu, nativeImage,
    net, MessageChannelMain, Notification, powerMonitor, screen, systemPreferences, inAppPurchase, pushNotifications, nativeTheme,
    autoUpdater, utilityProcess, session } = electron
  const http = require('node:http')
  const { writeFileSync, mkdtempSync } = require('node:fs')
  const { join } = require('node:path')
  const { tmpdir } = require('node:os')
  const read = (object, name) => {
    try {
      const value = object[name]
      return value === null ? 'null' : typeof value
    } catch (error) { return `throws ${error.message.slice(0, 80)}` }
  }
  const all = (object, names) => Object.fromEntries(names.map((name) => [name, read(object, name)]))

  const server = http.createServer((request, response) => {
    if (request.url === '/file') response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment' })
    response.end('abc')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const folder = mkdtempSync(join(tmpdir(), 'unlisted-'))

  const window = new BrowserWindow({ show: false })
  const request = net.request(`${base}/`)
  const response = await new Promise((resolve) => { request.on('response', resolve); request.end() })
  const item = await new Promise((resolve) => {
    session.defaultSession.once('will-download', (_event, download) => { download.setSavePath(join(folder, 'file')); resolve(download) })
    session.defaultSession.downloadURL(`${base}/file`)
  })
  const script = join(folder, 'child.js')
  writeFileSync(script, 'setTimeout(() => {}, 60000)')
  const child = utilityProcess.fork(script, [], { stdio: 'pipe' })
  await new Promise((resolve) => child.once('spawn', resolve))
  const channel = new MessageChannelMain()
  const tray = new Tray(nativeImage.createEmpty())

  const classes = { BaseWindow, BrowserWindow, Menu, NativeImage: nativeImage, UtilityProcess: utilityProcess, TouchBar, Notification }
  const objects = {
    BaseWindow: new BaseWindow({ show: false }),
    BrowserWindow: window,
    View: new View(),
    WebContentsView: new WebContentsView(),
    ImageView: new ImageView(),
    Menu: new Menu(),
    MenuItem: new MenuItem({ label: 'item' }),
    Tray: tray,
    TouchBar: new TouchBar({ items: [] }),
    Dock: app.dock,
    ShareMenu: new ShareMenu({ urls: [] }),
    NativeImage: nativeImage.createEmpty(),
    DownloadItem: item,
    ClientRequest: request,
    IncomingMessage: response,
    MessageChannelMain: channel,
    MessagePortMain: channel.port1,
    UtilityProcess: child,
    Notification: new Notification({ title: 'title' }),
    PowerMonitor: powerMonitor,
    Screen: screen,
    SystemPreferences: systemPreferences,
    InAppPurchase: inAppPurchase,
    PushNotifications: pushNotifications,
    NativeTheme: nativeTheme,
    AutoUpdater: autoUpdater
  }
  const answered = {}
  for (const [name, members] of Object.entries(DECLARED)) {
    answered[name] = {
      static: members.static.length === 0 ? {} : all(classes[name], members.static),
      instance: objects[name] === undefined ? 'absent' : all(objects[name], members.instance)
    }
  }
  const values = {
    dock: typeof app.dock,
    applicationMenu: typeof app.applicationMenu,
    menuItem: (({ accelerator, icon, sublabel, toolTip, id, role, commandId, registerAccelerator, userAccelerator, badge, sharingItem, menu }) =>
      ({ accelerator, icon, sublabel, toolTip, id, role, commandId: typeof commandId, registerAccelerator, userAccelerator, badge, sharingItem, menu: typeof menu }))(Menu.buildFromTemplate([{ label: 'item' }]).items[0]),
    window: { closable: window.closable, focusable: window.focusable, excludedFromShownWindowsMenu: window.excludedFromShownWindowsMenu, accessibleTitle: window.accessibleTitle, snapped: window.snapped, kiosk: window.kiosk, shadow: window.shadow, fullScreenable: window.fullScreenable, resizable: window.resizable, title: window.title },
    touchBarEscapeItem: new TouchBar({ items: [] }).escapeItem,
    backgroundBlur: (() => { try { return String(new View().setBackgroundBlur(4)) } catch (error) { return `throws ${error.message.slice(0, 80)}` } })(),
    requestUploadProgress: request.getUploadProgress(),
    chunkedEncoding: request.chunkedEncoding,
    pid: typeof child.pid
  }
  // Keys made by `sendInputEvent`: who hears them.
  const keyed = new BrowserWindow({ width: 300, height: 200 })
  await keyed.loadURL('data:text/html,<input autofocus><script>window.seen=[];addEventListener("keydown",e=>seen.push([e.key,e.isTrusted]))</script>')
  keyed.focus()
  const heard = []
  let prevent = false
  keyed.webContents.on('before-input-event', (event, input) => { heard.push(`before ${input.type} ${input.key} ${input.control}`); if (prevent) event.preventDefault() })
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'file', submenu: [{ label: 'k', accelerator: 'Control+K', click: () => heard.push('menu') }] }]))
  const press = async (held) => {
    prevent = held
    heard.length = 0
    keyed.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers: ['control'] })
    keyed.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'K', modifiers: ['control'] })
    await wait(500)
    return { heard: [...heard], page: await keyed.webContents.executeJavaScript('seen.splice(0)') }
  }
  values.injected = { plain: await press(false), prevented: await press(true) }
  values.download = { initiator: item.getInitiatorOrigin(), savePath: typeof item.savePath }
  Menu.setApplicationMenu(null)
  keyed.destroy()
  child.kill()
  tray.destroy()
  server.close()
  return { answered, values }
}
