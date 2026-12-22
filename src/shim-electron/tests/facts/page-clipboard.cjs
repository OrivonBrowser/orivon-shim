// What a page can do with the clipboard by `execCommand`, with every permission refused and then allowed: whether a
// `copy` listener carries text and HTML together, and whether `paste` answers at all.
module.exports = async ({ clipboard, session }, { page }) => {
  let allowed = false
  session.defaultSession.setPermissionCheckHandler(() => allowed)
  session.defaultSession.setPermissionRequestHandler((contents, permission, answer) => { answer(allowed) })
  const window = await page('<!doctype html><title>fact</title><input>')
  window.focus()
  window.webContents.focus()
  const run = (code) => window.webContents.executeJavaScript(code, true)
  const copy = await run(`(() => {
    const listener = (event) => { event.preventDefault(); event.clipboardData.setData('text/plain', 'T'); event.clipboardData.setData('text/html', '<b>H</b>') }
    document.addEventListener('copy', listener, true)
    const done = document.execCommand('copy')
    document.removeEventListener('copy', listener, true)
    return done
  })()`)
  const types = (await clipboard.read()).flatMap((item) => item.types).sort()
  const denied = await run("document.querySelector('input').focus(); document.execCommand('paste')")
  allowed = true
  const permitted = await run("document.execCommand('paste')")
  return { copy, typesAfterCopy: types, pasteDenied: denied, pasteAllowed: permitted }
}
