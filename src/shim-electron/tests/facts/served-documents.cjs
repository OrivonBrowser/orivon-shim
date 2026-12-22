// What a page an app serves from its own scheme reads of itself, and what `webContents` says as it loads, navigates and
// fails.
const PAGE = '<!doctype html><title>served</title><body><a id="next" href="/next">next</a>' +
  '<script>window.__inline = true</script><script src="/classic.js"></script><script type="module" src="./module.js"></script>'

module.exports = async ({ protocol, BrowserWindow }, { wait }) => {
  const types = { html: 'text/html', js: 'text/javascript', css: 'text/css' }
  const serve = (request) => {
    const { pathname } = new URL(request.url)
    const answer = (body, type = 'html', status = 200) => new Response(body, { status, headers: { 'content-type': types[type] } })
    if (pathname === '/' || pathname === '/index.html') return answer(PAGE)
    if (pathname === '/next') return answer('<!doctype html><title>next</title>')
    if (pathname === '/classic.js') return answer('window.__classic = document.currentScript.src', 'js')
    if (pathname === '/module.js') return answer('window.__module = import.meta.url', 'js')
    if (pathname === '/missing') return answer('<title>missing</title>', 'html', 404)
    if (pathname === '/fails') return answer('<title>fails</title>', 'html', 500)
    if (pathname === '/throws') throw new Error('nothing here')
    if (pathname === '/errored') return Response.error()
    if (pathname === '/redirect') return new Response('', { status: 302, headers: { location: '/next' } })
    return answer('', 'html', 404)
  }
  protocol.handle('app', serve)

  const window = new BrowserWindow({ show: false })
  const contents = window.webContents
  const events = []
  for (const name of ['did-start-navigation', 'will-navigate', 'did-navigate', 'did-navigate-in-page', 'did-fail-load', 'did-finish-load', 'dom-ready']) {
    contents.on(name, (...args) => {
      if (name === 'did-fail-load') events.push([name, args[1], args[2], args[3]])
      else if (name === 'did-navigate') events.push([name, args[1], args[2], args[3]])
      else if (name === 'did-start-navigation') events.push([name, args[0].url ?? args[1]])
      else if (name === 'will-navigate') events.push([name, args[0].url ?? args[1]])
      else if (name === 'did-navigate-in-page') events.push([name, args[1]])
      else events.push([name])
    })
  }
  const run = async (code) => await contents.executeJavaScript(code, true)
  const step = async (work) => {
    events.length = 0
    let rejected = null
    try { await work() } catch (error) { rejected = error.message }
    await wait(600)
    return { rejected, url: contents.getURL(), events: events.slice() }
  }
  const load = (path) => step(() => window.loadURL(`app://-${path}`))

  const first = await load('/index.html')
  const page = await run(`({ href: location.href, origin: location.origin, protocol: location.protocol, host: location.host,
    pathname: location.pathname, documentURL: document.URL, baseURI: document.baseURI, inline: window.__inline, classic: window.__classic,
    module: window.__module })`)
  const kept = await run(`(async () => { localStorage.setItem('k', 'v'); document.cookie = 'c=1'
    const opened = await new Promise((resolve) => { const r = indexedDB.open('d'); r.onsuccess = () => resolve(true); r.onerror = () => resolve(false) })
    return { cookie: document.cookie, idb: opened } })()`)
  const reloaded = await step(async () => { contents.reload() })
  const after = await run(`({ stored: localStorage.getItem('k'), cookie: document.cookie })`)
  const link = await step(async () => { await run('document.getElementById("next").click()') })
  const location = await step(async () => { await run('location.href = "app://-/index.html"') })
  const pushed = await step(async () => { await run('history.pushState(null, "", "/pushed")') })
  const missing = await load('/missing')
  const unknown = await load('/nothing')
  const fails = await load('/fails')
  const throws = await load('/throws')
  const errored = await load('/errored')
  const redirect = await load('/redirect')
  const unhandled = await step(() => window.loadURL('other://-/x'))
  return { first, page, kept, reloaded, after, link, location, pushed, missing, unknown, fails, throws, errored, redirect, unhandled }
}
module.exports.privileged = [{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]
