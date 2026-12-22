// What a `webContents` says as a page loads and moves: the order of the load events and what `did-navigate` names, the
// events of the page's own navigation, the arguments of `console-message`, `page-title-updated` and
// `did-change-theme-color`, and an entry of `navigationHistory`.
module.exports = async ({ BrowserWindow }, { page, wait }) => {
  const source = await page('<!doctype html><title>first</title><meta name="theme-color" content="red">')
  const address = source.webContents.getURL()
  source.destroy()
  const window = new BrowserWindow({ show: false })
  const contents = window.webContents
  const heard = []
  const names = ['did-start-loading', 'did-start-navigation', 'will-navigate', 'did-frame-navigate', 'did-navigate', 'did-navigate-in-page',
    'page-title-updated', 'did-change-theme-color', 'dom-ready', 'did-finish-load', 'did-stop-loading']
  for (const name of names) {
    contents.on(name, (event, ...args) => {
      heard.push([name, ...args.filter((arg) => typeof arg !== 'number' || name === 'did-navigate').slice(0, 2)])
    })
  }
  const said = []
  contents.on('console-message', (details, level, message) => { said.push([details.level, level, message]) })
  await contents.loadURL(address)
  await wait(300)
  const load = heard.splice(0)
  await contents.executeJavaScript("console.warn('w', 2); history.pushState(null, '', '#a')")
  await wait(300)
  const inPage = heard.splice(0).map(([name]) => name)
  const entry = contents.navigationHistory.getEntryAtIndex(0)
  return {
    load: load.map((each) => each.map((value) => typeof value === 'string' ? value.replace(address, '<address>') : value)),
    inPage,
    console: said,
    entry: { keys: Object.keys(entry).sort(), title: entry.title }
  }
}
