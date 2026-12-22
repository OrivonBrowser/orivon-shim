// What `session.extensions` and the `chrome.*` an extension sees do, which the type file does not say.
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')

const write = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), typeof text === 'string' ? text : JSON.stringify(text))
  }
  return root
}

module.exports = async ({ session, app, BrowserWindow }, { wait }) => {
  const http = require('node:http')
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-facts-ext-'))
  const ext = session.defaultSession.extensions
  const failure = async (fn) => { try { return { value: await fn() } } catch (error) { return { error: error.message.split(top).join('<dir>') } } }
  const bad = (name, manifest) => write(path.join(top, name), manifest === undefined ? { 'x.txt': 'x' } : { 'manifest.json': manifest })
  const answers = {}
  answers.errors = {
    missing: await failure(() => ext.loadExtension(path.join(top, 'nowhere'))),
    relative: await failure(() => ext.loadExtension('nowhere')),
    noManifest: await failure(() => ext.loadExtension(bad('none'))),
    badJson: await failure(() => ext.loadExtension(bad('json', '{ nope'))),
    notObject: await failure(() => ext.loadExtension(bad('array', '[]'))),
    noName: await failure(() => ext.loadExtension(bad('noname', { version: '1', manifest_version: 3 }))),
    noVersion: await failure(() => ext.loadExtension(bad('nover', { name: 'n', manifest_version: 3 }))),
    badVersion: await failure(() => ext.loadExtension(bad('badver', { name: 'n', version: 'x', manifest_version: 3 }))),
    noManifestVersion: await failure(() => ext.loadExtension(bad('nomv', { name: 'n', version: '1' }))),
    manifestVersion4: await failure(() => ext.loadExtension(bad('mv4', { name: 'n', version: '1', manifest_version: 4 }))),
    missingContentScript: await failure(() => ext.loadExtension(bad('nocs', { name: 'n', version: '1', manifest_version: 3, content_scripts: [{ matches: ['<all_urls>'], js: ['gone.js'] }] }))),
    badMatch: await failure(() => ext.loadExtension(write(path.join(top, 'badmatch'), { 'manifest.json': { name: 'n', version: '1', manifest_version: 3, content_scripts: [{ matches: ['nope'], js: ['a.js'] }] }, 'a.js': '1' }))),
    missingWorker: await failure(() => ext.loadExtension(bad('nosw', { name: 'n', version: '1', manifest_version: 3, background: { service_worker: 'gone.js' } }))),
    badPermission: await failure(async () => (await ext.loadExtension(bad('perm', { name: 'perm', version: '1', manifest_version: 3, permissions: ['nope'] }))).name)
  }
  await wait(200)
  answers.unknown = { get: ext.getExtension('a'.repeat(32)) ?? null, remove: await failure(() => ext.removeExtension('a'.repeat(32))) }
  const events = []
  for (const name of ['extension-loaded', 'extension-ready', 'extension-unloaded']) ext.on(name, (event, extension) => events.push([name, extension.name, typeof event.preventDefault]))

  const main = write(path.join(top, 'main'), {
    'manifest.json': {
      name: 'Probe', version: '1.2.3', manifest_version: 3, description: 'd', permissions: ['storage', 'tabs', 'scripting'], host_permissions: ['<all_urls>'],
      background: { service_worker: 'bg.js' },
      content_scripts: [
        { matches: ['<all_urls>'], js: ['start.js'], run_at: 'document_start', all_frames: true },
        { matches: ['<all_urls>'], js: ['end.js'], run_at: 'document_end' },
        { matches: ['<all_urls>'], js: ['idle.js'], css: ['a.css'] },
        { matches: ['<all_urls>'], exclude_matches: ['*://*/excluded*'], js: ['excl.js'] },
        { matches: ['<all_urls>'], js: ['mainworld.js'], world: 'MAIN', run_at: 'document_start' }
      ]
    },
    'a.css': 'body { color: rgb(1, 2, 3) !important }',
    'start.js': 'var shared = "start"; const local = 1; document.documentElement.dataset.start = document.readyState + "," + (document.body === null)',
    'end.js': 'document.documentElement.dataset.end = document.readyState + "," + typeof shared + "," + typeof local',
    'excl.js': 'document.documentElement.dataset.excl = "ran"',
    'mainworld.js': 'window.fromMain = typeof chrome + "," + typeof (globalThis.chrome && chrome.runtime && chrome.runtime.id)',
    'idle.js': `document.documentElement.dataset.idle = document.readyState
window.fromContent = 1
;(async () => {
  const out = {}
  out.id = chrome.runtime.id
  out.url = chrome.runtime.getURL('p.html')
  out.manifestName = chrome.runtime.getManifest().name
  out.runtimeKeys = Object.keys(chrome.runtime).sort().join(' ')
  out.chromeKeys = Object.keys(chrome).sort().join(' ')
  out.pageVar = typeof window.pageVar
  out.reply = await chrome.runtime.sendMessage({ q: 'sender', when: new Date(0), u: undefined, n: NaN })
  out.callback = await new Promise((resolve) => chrome.runtime.sendMessage({ q: 'async' }, resolve))
  out.promised = await chrome.runtime.sendMessage({ q: 'promise' })
  out.none = await chrome.runtime.sendMessage({ q: 'none' }).then((v) => ({ v: v === undefined ? 'undefined' : v }), (e) => ({ error: e.message }))
  out.port = await new Promise((resolve) => {
    const port = chrome.runtime.connect({ name: 'p' })
    port.onMessage.addListener((m) => { resolve({ m, name: port.name }); port.disconnect() })
    port.postMessage({ hello: 1 })
  })
  await chrome.storage.local.set({ a: 1, b: { c: [1] } })
  out.storage = await chrome.storage.local.get(null)
  out.storageDefaults = await chrome.storage.local.get({ z: 5, a: 0 })
  document.documentElement.dataset.done = JSON.stringify(out)
})()`,
    'bg.js': `const log = []
chrome.runtime.onInstalled.addListener((d) => log.push(['installed', d.reason, Object.keys(d).sort().join(' ')]))
chrome.runtime.onMessage.addListener((m, sender, respond) => {
  if (m.q === 'sender') respond({ sender: { keys: Object.keys(sender).sort().join(' '), id: sender.id === chrome.runtime.id, tabKeys: sender.tab && Object.keys(sender.tab).sort().join(' '), frameId: sender.frameId, url: sender.url && new URL(sender.url).pathname, origin: sender.origin && sender.origin.slice(0, 16) }, when: m.when, hasU: 'u' in m, n: m.n })
  else if (m.q === 'async') { setTimeout(() => respond('later'), 50); return true }
  else if (m.q === 'promise') return Promise.resolve('promised')
})
chrome.runtime.onConnect.addListener((port) => { port.onMessage.addListener((m) => port.postMessage({ echo: m, sender: port.sender && port.sender.id === chrome.runtime.id })); port.onDisconnect.addListener(() => log.push(['disconnect'])) })
chrome.runtime.onMessage.addListener((m, s, respond) => {
  if (m.q !== 'state') return
  (async () => {
    const tabs = await chrome.tabs.query({})
    const active = await chrome.tabs.query({ active: true, currentWindow: true })
    const toTab = await chrome.tabs.sendMessage(s.tab.id, { to: 'content' }).catch((e) => e.message)
    const exec = await chrome.scripting.executeScript({ target: { tabId: s.tab.id }, func: (x) => x + document.title, args: ['t:'] }).then((r) => r, (e) => e.message)
    respond({ log, tabs: tabs.length, tabKeys: tabs[0] && Object.keys(tabs[0]).sort().join(' '), active: active.length, toTab, exec, chromeKeys: Object.keys(chrome).sort().join(' ') })
  })()
  return true
})
`,
    'p.html': '<!doctype html><title>ext page</title><script src="p.js"></script>',
    'p.js': 'document.title = typeof chrome.runtime.id === "string" ? "ext:" + location.protocol : "no"'
  })
  const loaded = await ext.loadExtension(main)
  answers.object = { keys: Object.keys(loaded).sort(), id: /^[a-p]{32}$/.test(loaded.id), name: loaded.name, version: loaded.version, url: loaded.url.replace(loaded.id, '<id>'), path: loaded.path === main, manifestKeys: Object.keys(loaded.manifest).sort() }
  await wait(500)
  answers.again = await failure(async () => (await ext.loadExtension(main)).id === loaded.id)
  answers.all = ext.getAllExtensions().map((each) => each.name)
  answers.get = ext.getExtension(loaded.id)?.name
  const server = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(request.url === '/frame' ? '<!doctype html><title>frame</title><body>f' : `<!doctype html><title>page</title><script>var pageVar = 1; window.seenAtScript = document.documentElement.dataset.start</script><body>x<iframe src="/frame"></iframe>`)
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const window = new BrowserWindow({ show: false })
  const base = `http://127.0.0.1:${server.address().port}`
  await window.loadURL(`${base}/`)
  const js = (code) => window.webContents.executeJavaScript(code)
  for (let n = 0; n < 40 && !(await js('!!document.documentElement.dataset.done')); n++) await wait(100)
  answers.content = await js('({ ...document.documentElement.dataset, color: getComputedStyle(document.body).color, seenAtScript, fromMain: window.fromMain, leaked: typeof window.fromContent, frameStart: frames[0].document.documentElement.dataset.start, frameEnd: frames[0].document.documentElement.dataset.end ?? null })')
  answers.content.done = answers.content.done === undefined ? 'missing' : JSON.parse(answers.content.done)
  answers.background = await window.webContents.executeJavaScript('1').then(async () => {
    const second = write(path.join(top, 'asker'), { 'manifest.json': { name: 'Asker', version: '1', manifest_version: 3 } })
    void second
    return null
  })
  await window.loadURL(`${base}/excluded`)
  await wait(300)
  answers.excluded = await js('document.documentElement.dataset.excl ?? null')
  const page = await failure(async () => { await window.loadURL(`chrome-extension://${loaded.id}/p.html`); return window.getTitle() || await js('document.title') })
  answers.extensionPage = page.error !== undefined ? { error: page.error.slice(0, 60) } : page
  ext.removeExtension(loaded.id)
  await wait(100)
  answers.afterRemove = { all: ext.getAllExtensions().map((each) => each.name), get: ext.getExtension(loaded.id) ?? null }
  await window.loadURL(`${base}/`)
  await wait(300)
  answers.afterRemove.ran = await js('document.documentElement.dataset.start ?? null')
  answers.events = events
  answers.oldNames = { load: typeof session.defaultSession.loadExtension, all: typeof session.defaultSession.getAllExtensions }
  answers.partition = session.fromPartition('other').extensions.getAllExtensions().length
  window.destroy()
  server.close()
  fs.rmSync(top, { recursive: true, force: true })
  return answers
}
