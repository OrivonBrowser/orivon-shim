// The order of the events of closing and quitting, what `app.quit()` emits before it returns, what a prevented
// `close` or `before-quit` stops, and what `app.exit` and the single instance lock answer. `will-quit` is prevented
// throughout, so the run stays alive to report.
module.exports = async ({ app, BrowserWindow }, { wait }) => {
  let log = []
  const note = (name) => () => { log.push(name) }
  app.on('window-all-closed', note('window-all-closed'))
  app.on('before-quit', note('before-quit'))
  app.on('will-quit', (event) => { log.push('will-quit'); event.preventDefault() })
  app.on('quit', note('quit'))
  const open = () => {
    const window = new BrowserWindow({ show: false })
    window.on('close', note('close'))
    window.on('closed', note('closed'))
    return window
  }
  const taken = async () => { await wait(600); const entries = log; log = []; return entries }

  let window = open()
  window.close()
  log.push('close() returned')
  const windowClosed = await taken()

  window = open()
  window.destroy()
  log.push('destroy() returned')
  const windowDestroyed = await taken()

  open()
  open()
  app.quit()
  log.push('quit() returned')
  const appQuit = await taken()

  window = open()
  const refuse = (event) => { log.push('refused'); event.preventDefault() }
  window.on('close', refuse)
  app.quit()
  const quitWithCloseRefused = await taken()
  window.removeListener('close', refuse)
  app.once('before-quit', (event) => { event.preventDefault() })
  app.quit()
  const quitRefused = await taken()
  window.destroy()
  await taken()

  const lock = [app.hasSingleInstanceLock(), app.requestSingleInstanceLock(), app.requestSingleInstanceLock(), app.hasSingleInstanceLock()]
  app.releaseSingleInstanceLock()
  lock.push(app.hasSingleInstanceLock())
  return { windowClosed, windowDestroyed, appQuit, quitWithCloseRefused, quitRefused, lock }
}
