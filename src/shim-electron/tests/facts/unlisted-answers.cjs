// What the members Linux has, though a tab has nothing behind them, answer in Electron: the window's properties read
// back after being set, and the calls of purchases, images and saved window state.
module.exports = async ({ BrowserWindow, BaseWindow, Menu, nativeImage, inAppPurchase, View }) => {
  const attempt = async (run) => {
    try {
      const value = await run()
      if (value === undefined) return 'undefined'
      if (ArrayBuffer.isView(value)) return { bytes: value.byteLength }
      return value !== null && typeof value === 'object' && typeof value.isEmpty === 'function' ? { imageEmpty: value.isEmpty() } : value
    } catch (error) { return { threw: `${error.name}: ${error.message.slice(0, 80)}` } }
  }
  const window = new BaseWindow({ show: false, title: 'given' })
  const properties = {}
  for (const [name, set] of Object.entries({
    accessibleTitle: 'spoken', closable: false, documentEdited: true, excludedFromShownWindowsMenu: true, focusable: false, kiosk: false,
    maximizable: false, minimizable: false, movable: false, representedFilename: '/a', resizable: false, shadow: false, fullScreenable: false,
    title: 'set', visibleOnAllWorkspaces: true, menuBarVisible: false, autoHideMenuBar: true, snapped: true, tabbingIdentifier: 'x'
  })) {
    const before = await attempt(() => window[name])
    const thrown = await attempt(() => { window[name] = set })
    properties[name] = { before, after: await attempt(() => window[name]), ...(thrown === 'undefined' ? {} : { thrown }) }
  }
  const item = Menu.buildFromTemplate([{ role: 'copy' }]).items[0]
  return {
    properties,
    closableAfter: window.isClosable(),
    canMakePayments: await attempt(() => inAppPurchase.canMakePayments()),
    getReceiptURL: await attempt(() => inAppPurchase.getReceiptURL()),
    purchaseProduct: await attempt(() => inAppPurchase.purchaseProduct('x')),
    nativeHandle: await attempt(() => nativeImage.createEmpty().getNativeHandle()),
    menuSymbol: await attempt(() => nativeImage.createMenuSymbol('x')),
    macTemplate: nativeImage.createEmpty().isMacTemplateImage,
    clearPersistedState: await attempt(() => BaseWindow.clearPersistedState('x')),
    mediaSourceId: (await attempt(() => window.getMediaSourceId())).replace(/\d+/g, 'N'),
    contentProtected: await attempt(() => window.isContentProtected()),
    blur: await attempt(() => new View().setBackgroundBlur(4)),
    role: { role: item.role, label: item.label, accelerator: await attempt(() => item.accelerator), submenu: await attempt(() => item.submenu), icon: await attempt(() => item.icon), id: await attempt(() => item.id) }
  }
}
