// What a window answers about itself: its title, its bounds, which lists hold it, and what closing its parent does.
module.exports = async ({ BrowserWindow, BaseWindow, app }, { wait, page }) => {
  const main = await page()
  const titled = new BrowserWindow({ title: 'Given', show: false, width: 400, height: 300 })
  const titleBefore = titled.getTitle()
  await titled.loadURL('data:text/html,<title>Paged</title>')
  const titleAfter = titled.getTitle()
  const untitled = new BrowserWindow({ show: false })
  const base = new BaseWindow({ show: false, title: 'Base' })
  const sizes = { given: titled.getSize(), content: titled.getContentSize(), untouched: untitled.getSize() }
  titled.setSize(500, 350)
  sizes.afterSetSizeWhileHidden = titled.getSize()
  const lists = { browserWindows: BrowserWindow.getAllWindows().length, baseWindows: BaseWindow.getAllWindows().length }
  const events = []
  const listen = (window, who) => {
    for (const name of ['close', 'closed', 'show', 'hide', 'resize', 'move', 'minimize', 'restore', 'maximize', 'unmaximize']) window.on(name, () => events.push(`${who}:${name}`))
  }
  const parent = new BrowserWindow({ width: 300, height: 200 })
  const child = new BrowserWindow({ parent, width: 200, height: 100 })
  await wait(300)
  listen(parent, 'parent')
  listen(child, 'child')
  const visible = { shownByDefault: parent.isVisible(), child: child.isVisible() }
  child.hide()
  visible.hidden = child.isVisible()
  child.show()
  child.setSize(220, 120)
  await wait(300)
  const childList = parent.getChildWindows().length
  parent.close()
  await wait(500)
  const afterParent = { childDestroyed: child.isDestroyed(), events }
  main.destroy()
  return { titleBefore, titleAfter, untitled: untitled.getTitle() === app.getName() ? 'the app name' : untitled.getTitle(), baseTitle: base.getTitle(), sizes, lists, visible, childList, afterParent }
}
