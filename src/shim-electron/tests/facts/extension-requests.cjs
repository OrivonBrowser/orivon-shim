// What `chrome.webRequest` hears and may change in an extension of a session, what `tabs.query` answers for `active`
// and `currentWindow`, and what a module service worker and `import()` in a content script do.
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')

const write = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), typeof text === 'string' ? text : JSON.stringify(text))
  }
  return root
}

module.exports = async ({ session, BrowserWindow }, { wait }) => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-facts-extreq-'))
  const root = write(path.join(top, 'e'), {
    'manifest.json': {
      name: 'R', version: '1', manifest_version: 3, permissions: ['webRequest', 'tabs'], host_permissions: ['<all_urls>'],
      background: { service_worker: 'bg.js', type: 'module' },
      content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }],
      web_accessible_resources: [{ resources: ['m.js'], matches: ['<all_urls>'] }]
    },
    'dep.js': 'export let count = 1; export const bump = () => { count++ }; export default "dep"',
    'm.js': 'export default "from m"; export const url = import.meta.url',
    'bg.js': `import word, { count, bump } from './dep.js'
const events = []
const note = (name) => (d) => { if (d.url.includes('/probe')) events.push([name, Object.keys(d).sort().join(' '), d.method, d.type, d.tabId > 0, d.frameId, d.statusCode, d.statusLine]) }
const filter = { urls: ['<all_urls>'] }
chrome.webRequest.onBeforeRequest.addListener(note('onBeforeRequest'), filter)
chrome.webRequest.onBeforeSendHeaders.addListener(note('onBeforeSendHeaders'), filter, ['requestHeaders'])
chrome.webRequest.onSendHeaders.addListener(note('onSendHeaders'), filter)
chrome.webRequest.onHeadersReceived.addListener(note('onHeadersReceived'), filter, ['responseHeaders'])
chrome.webRequest.onResponseStarted.addListener(note('onResponseStarted'), filter)
chrome.webRequest.onCompleted.addListener(note('onCompleted'), filter)
chrome.webRequest.onErrorOccurred.addListener(note('onErrorOccurred'), filter)
chrome.runtime.onMessage.addListener((m, s, respond) => {
  (async () => {
    const lazy = await import('./m.js').then((x) => x.default, (e) => e.message.slice(0, 60))
    bump()
    const q = async (f) => (await chrome.tabs.query(f)).map((t) => ({ id: t.id, active: t.active, url: new URL(t.url).pathname }))
    respond({
      word, count, lazy, events,
      all: await q({}), active: await q({ active: true }), activeHere: await q({ active: true, currentWindow: true }),
      here: await q({ currentWindow: true }), last: await q({ active: true, lastFocusedWindow: true }), inactive: await q({ active: false }), sender: s.tab && { id: s.tab.id, active: s.tab.active }
    })
  })()
  return true
})`,
    'c.js': `;(async () => {
  const out = {}
  out.imported = await import(chrome.runtime.getURL('m.js')).then((x) => ({ default: x.default, url: x.url.slice(0, 19) }), (e) => e.message.slice(0, 80))
  await fetch('/probe').then((r) => r.text())
  await new Promise((r) => setTimeout(r, 300))
  out.bg = await chrome.runtime.sendMessage({})
  document.documentElement.dataset.done = JSON.stringify(out)
})()`
  })
  await session.defaultSession.extensions.loadExtension(root)
  const server = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end('<!doctype html><title>p</title><body>x')
  })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const base = `http://127.0.0.1:${server.address().port}`
  const first = new BrowserWindow({ show: false })
  await first.loadURL(`${base}/one`)
  const second = new BrowserWindow({ show: false })
  await second.loadURL(`${base}/two`)
  const js = (code) => second.webContents.executeJavaScript(code)
  for (let n = 0; n < 60 && !(await js('!!document.documentElement.dataset.done')); n++) await wait(100)
  const answers = await js('JSON.parse(document.documentElement.dataset.done ?? "null")')
  first.destroy()
  second.destroy()
  server.close()
  fs.rmSync(top, { recursive: true, force: true })
  return answers
}
