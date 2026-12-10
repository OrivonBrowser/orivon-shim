// The smallest Electron app that has every part the runtime runs: a main with one window and two IPC sites, a
// preload that exposes one key and hears `DOMContentLoaded`, and a page with a classic and a module script. Each
// source is the app's own file, as its author wrote it for Electron. `TOY_ORDER` is what the page records in real
// Electron, which is what it must record here.

export const TOY_MAIN = `
const { app, BrowserWindow, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

ipcMain.handle('read-note', (event, text) => {
  const file = path.join(app.getPath('userData'), 'note.txt')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return fs.readFileSync(file, 'utf8')
})

ipcMain.on('ping', (event, n) => event.reply('pong', n + 1))

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 640,
    height: 480,
    backgroundColor: '#ffffff',
    webPreferences: { preload: path.join(__dirname, 'preload.js') }
  })
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('from-main', 'hello from main')
  })
  win.loadFile('index.html')
})

app.on('window-all-closed', () => app.quit())
`

export const TOY_PRELOAD = `
const { contextBridge, ipcRenderer } = require('electron')

const marks = ['preload']

// The page's own listener runs after this one: this file ran first and registered first.
document.addEventListener('DOMContentLoaded', () => {
  document.documentElement.dataset.preload = 'dom-content-loaded'
})

contextBridge.exposeInMainWorld('toy', {
  preloadMarks: () => marks.slice(),
  readNote: text => ipcRenderer.invoke('read-note', text),
  ping: n => new Promise(resolve => {
    ipcRenderer.once('pong', (event, reply) => resolve(reply))
    ipcRenderer.send('ping', n)
  }),
  onFromMain: callback => {
    ipcRenderer.on('from-main', (event, text) => callback(text))
  }
})
`

export const TOY_CLASSIC = `
// A classic script runs where the parser meets it: document.readyState is "loading".
window.__order = window.toy.preloadMarks()
window.__mark = label => window.__order.push(label)
window.__mark('classic:' + document.readyState)

document.addEventListener('readystatechange', () => {
  window.__mark('readystatechange:' + document.readyState)
})
document.addEventListener('DOMContentLoaded', () => {
  window.__mark('DOMContentLoaded:preload=' + document.documentElement.dataset.preload)
})
window.addEventListener('load', () => window.__mark('load'))
window.addEventListener('pageshow', event => window.__mark('pageshow:persisted=' + event.persisted))
`

export const TOY_MODULE = `
// A module script is deferred: it runs after the parser finishes and before DOMContentLoaded.
window.__mark('module:' + document.readyState)

const show = (id, text) => { document.getElementById(id).textContent = text }

// Resolves with the finished order once main's message, the file round trip and the ping reply are in.
window.__done = new Promise(resolve => {
  window.toy.onFromMain(text => {
    window.__mark('from-main:' + text)
    show('from-main', 'from main: ' + text)
    window.toy.readNote('note kept by main')
      .then(note => {
        window.__mark('read-note:' + note)
        show('note', 'note: ' + note)
        return window.toy.ping(1)
      })
      .then(n => {
        window.__mark('pong:' + n)
        show('ping', 'ping: ' + n)
        show('order', window.__order.join('\\n'))
        resolve(window.__order.slice())
      })
  })
})
`

/** The app's page as a build leaves it: the two scripts held, in their places. */
export const TOY_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Toy Electron app</title>
  <script type="orivon/held" data-orivon-type="classic" src="classic.js"></script>
  <script type="orivon/held" data-orivon-type="module" src="module.js"></script>
</head>
<body>
  <h1>Toy Electron app</h1>
  <div id="note">note: waiting</div>
  <div id="ping">ping: waiting</div>
  <div id="from-main">from main: waiting</div>
  <pre id="order">order: waiting</pre>
</body>
</html>`

/** `window.__order` once `await window.__done` has resolved. */
export const TOY_ORDER = [
  'preload',
  'classic:loading',
  'readystatechange:interactive',
  'module:interactive',
  'DOMContentLoaded:preload=dom-content-loaded',
  'readystatechange:complete',
  'load',
  'pageshow:persisted=false',
  'from-main:hello from main',
  'read-note:note kept by main',
  'pong:2'
]

/** A source as its bundle runs it: `require` is the shared runtime's, and `__dirname` the folder of main. */
export function asBundle (source: string, dirname: string): string {
  return `(function (require, __dirname) {${source}\n})(globalThis.__orivonElectron.runtime.require, ${JSON.stringify(dirname)})`
}
