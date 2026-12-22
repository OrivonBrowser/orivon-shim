// What a menu is in Electron on Linux: the default application menu, what a role gives an item, how checkboxes and radio
// items change, what `popup` and a click call, and in which order.
module.exports = async ({ app, Menu, MenuItem, BrowserWindow }, { page, wait }) => {
  const tree = (menu) => menu.items.map((item) => ({
    label: item.label,
    type: item.type,
    role: item.role ?? null,
    accelerator: item.accelerator ?? null,
    roleAccelerator: item.getDefaultRoleAccelerator?.() ?? null,
    enabled: item.enabled,
    visible: item.visible,
    checked: item.checked,
    submenu: item.submenu ? tree(item.submenu) : null
  }))
  const defaultMenu = Menu.getApplicationMenu()
  const roles = ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll', 'reload', 'forceReload', 'toggleDevTools',
    'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen', 'minimize', 'close', 'quit', 'about', 'toggleSpellChecker', 'zoom', 'front', 'hide',
    'services', 'fileMenu', 'editMenu', 'viewMenu', 'windowMenu', 'appMenu', 'help', 'window', 'recentDocuments', 'shareMenu']
  const byRole = {}
  for (const role of roles) {
    try { byRole[role] = tree(Menu.buildFromTemplate([{ role }]))[0] } catch (error) { byRole[role] = { error: error.message } }
  }
  const radios = Menu.buildFromTemplate([
    { label: 'a', type: 'radio' }, { label: 'b', type: 'radio' }, { type: 'separator' }, { label: 'c', type: 'radio' }, { label: 'd', type: 'radio', checked: true }
  ])
  const checkedAtFirst = radios.items.map((item) => item.checked)
  radios.items[1].checked = true
  const afterSet = radios.items.map((item) => item.checked)

  const clicks = []
  const box = Menu.buildFromTemplate([{ label: 'box', type: 'checkbox', click: (item, window, event) => { clicks.push([item.checked, window === undefined, typeof event, Object.keys(event ?? {}).sort()]) } }])
  box.items[0].click({}, undefined, undefined)

  const window = await page('<!doctype html><title>menus</title><body style="margin:0;height:100vh"><input autofocus>', {})
  const sizes = () => ({ inner: window.getContentSize(), outer: window.getSize(), visible: window.isMenuBarVisible(), auto: window.isMenuBarAutoHide() })
  const before = sizes()
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'File', submenu: [{ label: 'x' }] }]))
  await wait(300)
  const withMenu = sizes()
  window.setMenuBarVisibility(false)
  await wait(300)
  const hidden = sizes()
  window.setMenuBarVisibility(true)
  window.setAutoHideMenuBar(true)
  await wait(300)
  const autoHide = sizes()

  const order = []
  const popped = Menu.buildFromTemplate([{ label: 'one' }])
  popped.on('menu-will-show', () => order.push('menu-will-show'))
  popped.on('menu-will-close', () => order.push('menu-will-close'))
  popped.popup({ window, x: 10, y: 10, callback: () => order.push('callback') })
  order.push('popup returned')
  await wait(300)
  popped.closePopup(window)
  order.push('closePopup returned')
  await wait(300)

  return {
    defaultMenu: defaultMenu ? tree(defaultMenu) : null,
    byRole,
    radios: { checkedAtFirst, afterSet },
    clicks,
    bar: { before, withMenu, hidden, autoHide },
    popupOrder: order
  }
}
