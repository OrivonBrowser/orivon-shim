// What the classes and objects of macOS and Windows do where Linux has their names, and how a `BrowserView` follows a
// window that is resized.
module.exports = async (electron, { wait }) => {
  const { BrowserWindow, BrowserView, ImageView, ShareMenu, TouchBar, Menu, inAppPurchase, pushNotifications, systemPreferences, netLog } = electron
  const attempt = (run) => { try { const value = run(); return value === undefined ? 'undefined' : typeof value === 'object' ? 'object' : value } catch (error) { return `THREW ${error.name}: ${error.message.slice(0, 100)}` } }
  Menu.setApplicationMenu(null)
  const window = new BrowserWindow({ show: false, width: 400, height: 300, useContentSize: true })
  const value = {
    shareMenu: attempt(() => new ShareMenu({ urls: [] })),
    shareMenuPopup: attempt(() => new ShareMenu({ urls: [] }).popup()),
    touchBar: attempt(() => new TouchBar({ items: [] })),
    touchBarItems: Object.fromEntries(['TouchBarButton', 'TouchBarColorPicker', 'TouchBarGroup', 'TouchBarLabel', 'TouchBarOtherItemsProxy', 'TouchBarPopover', 'TouchBarScrubber', 'TouchBarSegmentedControl', 'TouchBarSlider', 'TouchBarSpacer'].map((k) => [k, typeof TouchBar[k]])),
    setTouchBar: attempt(() => window.setTouchBar(new TouchBar({ items: [] }))),
    imageView: attempt(() => new ImageView()),
    netLogCurrentlyLogging: netLog.currentlyLogging,
    accent: attempt(() => systemPreferences.getAccentColor()).length,
    accentFormat: /^[0-9a-f]{8}$/.test(systemPreferences.getAccentColor()),
    systemPreferencesOn: typeof systemPreferences.on,
    inAppPurchaseOn: typeof inAppPurchase.on,
    pushOn: typeof pushNotifications.on
  }
  const view = new BrowserView()
  window.addBrowserView(view)
  const [width, height] = window.getContentSize()
  const resize = async (options, grow) => {
    view.setAutoResize({})
    window.setContentSize(width, height)
    await wait(300)
    view.setBounds({ x: 10, y: 20, width: 100, height: 100 })
    view.setAutoResize(options)
    window.setContentSize(width + grow.x, height + grow.y)
    await wait(300)
    return { from: [width, height], to: window.getContentSize(), bounds: view.getBounds() }
  }
  value.autoResize = {
    none: await resize({}, { x: 100, y: 60 }),
    size: await resize({ width: true, height: true }, { x: 100, y: 60 }),
    widthOnly: await resize({ width: true }, { x: 100, y: 60 }),
    horizontal: await resize({ horizontal: true }, { x: 100, y: 60 }),
    vertical: await resize({ vertical: true }, { x: 100, y: 60 })
  }
  window.destroy()
  return value
}
