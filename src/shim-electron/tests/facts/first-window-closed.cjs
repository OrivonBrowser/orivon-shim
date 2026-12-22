// What becomes of an app's other windows as its first one closes: which events fire, what stays listed, visible and
// focused, what the closed window and its `webContents` answer, and what happens to a child of the closed window.
module.exports = async ({ app, BrowserWindow }, { wait }) => {
  const run = async (end) => {
    let log = []
    const note = (name) => () => { log.push(name) }
    const all = () => log.push('window-all-closed')
    app.on('window-all-closed', all)
    const first = new BrowserWindow({ width: 600, height: 400 })
    const second = new BrowserWindow({ width: 500, height: 300 })
    const child = new BrowserWindow({ parent: first, width: 200, height: 150 })
    for (const [name, window] of [['first', first], ['second', second], ['child', child]]) {
      for (const event of ['close', 'closed', 'blur', 'focus', 'hide', 'maximize', 'resize']) window.on(event, note(`${name}:${event}`))
    }
    await wait(600)
    first.focus()
    await wait(600)
    log = []
    const contents = first.webContents
    const before = second.getSize()
    first[end]()
    await wait(800)
    const answer = {
      events: log.filter((name) => !/:(focus|blur|resize)$/.test(name)),
      listed: BrowserWindow.getAllWindows().length,
      second: { destroyed: second.isDestroyed(), visible: second.isVisible(), maximized: second.isMaximized(), sameSize: String(second.getSize()) === String(before) },
      child: child.isDestroyed() ? { destroyed: true } : { destroyed: false, visible: child.isVisible(), parent: child.getParentWindow() === null ? null : 'kept' },
      first: { destroyed: first.isDestroyed(), contentsDestroyed: contents.isDestroyed() }
    }
    for (const window of BrowserWindow.getAllWindows()) window.destroy()
    await wait(400)
    app.removeListener('window-all-closed', all)
    return answer
  }
  return { close: await run('close'), destroy: await run('destroy') }
}
