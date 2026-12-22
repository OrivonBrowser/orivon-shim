// When a window of Electron on Linux draws the menu bar, how much room it takes, and which of a role and a `click` a click runs.
module.exports = async ({ app, Menu, BrowserWindow }, { wait }) => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'File', submenu: [{ label: 'x' }] }]))
  const measure = async (options) => {
    const window = new BrowserWindow({ width: 800, height: 600, useContentSize: false, ...options })
    await window.loadURL('data:text/html,<title>bar</title>')
    await wait(300)
    const answer = { content: window.getContentSize()[1], size: window.getSize()[1], visible: window.isMenuBarVisible(), auto: window.isMenuBarAutoHide() }
    window.destroy()
    return answer
  }
  const windows = {
    plain: await measure({}),
    frameless: await measure({ frame: false }),
    hiddenTitle: await measure({ titleBarStyle: 'hidden' }),
    autoHide: await measure({ autoHideMenuBar: true })
  }
  const window = new BrowserWindow({ show: false })
  window.setMenu(null)
  const clicked = []
  const roles = Menu.buildFromTemplate([
    { role: 'about', click: () => clicked.push('about') },
    { role: 'selectAll', click: () => clicked.push('selectAll') },
    { role: 'help', click: () => clicked.push('help') },
    { label: 'r', type: 'radio' }
  ])
  for (const item of roles.items) item.click({}, window, window.webContents)
  roles.items[3].click({}, window, window.webContents)
  const radio = roles.items[3].checked
  roles.items[3].checked = false
  return { windows, roleClicks: clicked, radioAfterTwoClicks: radio, radioSetFalse: roles.items[3].checked }
}
