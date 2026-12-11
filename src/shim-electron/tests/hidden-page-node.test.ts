// A hidden page built for Node, in a document. The page of a later window runs in a frame of the tab, and its script
// was bundled as the tab's was: it reads Node's globals bare at its top. Every part is the package's own, started by
// the boot; `support/hidden-page.ts` is the app tab and the browser's part in a frame, and each window of the test
// DOM is a realm with every built-in class of its own, as a browser's tab and frame are.
//
// What this DOM cannot show: a frame's own platform functions are Node's here, not a second set of the frame's
// realm. `frame-realm.test.ts` holds that part between two bare realms.

import { afterEach, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { until, type HeldPage } from './support/held-page.js'
import { loadFrame, openTab, type Site } from './support/hidden-page.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'static/main.html', hidden: false, require: false }, { path: 'static/worker.html', hidden: true, require: true }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/build`
}

const MAIN_PAGE = '<!doctype html><html><head><title>Main page</title></head><body></body></html>'
const hiddenPage = (script: string): string => `<!doctype html>
<html>
<head>
  <title>Hidden Window</title>
  <script type="orivon/held" data-orivon-type="classic">${script}</script>
</head>
<body></body>
</html>`

/**
 * Main, and two modules of the tab's runtime, defined as the runtime script carries Node's: each makes its values in
 * the tab's realm, and tests what it is handed against the tab's own classes.
 */
const MAIN = `(() => {
  const runtime = ${RUNTIME_GLOBAL}.runtime
  runtime.define('crypto', { randomBytes: (size) => Buffer.from('x'.repeat(size)) })
  runtime.define('fs', {
    writeFileSync: (path, data) => {
      if (!(data instanceof Uint8Array)) throw Object.assign(new TypeError('The "data" argument must be an instance of Buffer, TypedArray, or DataView.'), { code: 'ERR_INVALID_ARG_TYPE' })
      log('fs: wrote ' + data.length + ' bytes to ' + path)
    },
    readFileSync: (path) => { throw Object.assign(new Error("ENOENT: no such file or directory, open '" + path + "'"), { code: 'ENOENT' }) }
  })
  const { app, BrowserWindow, ipcMain } = runtime.require('electron')
  ipcMain.on('hidden-ready', () => { log('main: the hidden page ran to its end') })
  app.whenReady().then(() => {
    new BrowserWindow({ width: 500, height: 320 }).loadURL('file://${APP}/static/main.html')
    new BrowserWindow({ show: false, width: 150, height: 150 }).loadURL('file://${APP}/static/worker.html')
  })
})()`

/**
 * What the browser gives an app tab before any of its scripts: Node's globals, each made in the tab's realm.
 * `Buffer` is a class of the tab's own over its `Uint8Array`, as the `buffer` package's is.
 */
const NODE_IN_TAB = `
  class Buffer extends Uint8Array {
    static from (text) { return new Buffer(Array.from(text, (character) => character.charCodeAt(0))) }
  }
  Object.defineProperty(window, 'Buffer', { value: Buffer, writable: true, configurable: true, enumerable: false })
  window.global = window
  let made = 0
  const due = new Map()
  window.setImmediate = (run, ...args) => { const handle = ++made; due.set(handle, () => run(...args)); setTimeout(() => { const now = due.get(handle); due.delete(handle); if (now) now() }, 0); return handle }
  window.clearImmediate = (handle) => { due.delete(handle) }
`

const pages: HeldPage[] = []

/** The app, its tab and its hidden page: `log` is every line the three wrote, `errors` what the hidden page's scripts threw. */
async function start (hiddenScript: string): Promise<{ tab: HeldPage, frame: HeldPage, log: string[], errors: string[] }> {
  const site: Site = { config: CONFIG, files: { 'orivon-electron/main.js': MAIN }, log: [], pages }
  const tab = await openTab(site, MAIN_PAGE, (held) => { held.view.eval(NODE_IN_TAB) })
  const frame = await loadFrame(site, tab, 2, hiddenPage(hiddenScript))
  const errors: string[] = []
  frame.view.addEventListener('error', (event) => { errors.push(String((event as ErrorEvent).message)) })
  return { tab, frame, log: site.log, errors }
}

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

describe('a hidden page whose script was built for Node', () => {
  it('reads Node\'s globals bare at its top, and runs to its end', async () => {
    const { tab, frame, log, errors } = await start(`
      var marker = Buffer.from('e')
      var root = typeof global !== 'undefined' ? global : self
      log('hidden: Buffer made ' + marker.length + ' byte, global is ' + (root === window ? 'this window' : 'another object') + ', process.type is ' + process.type)
      setImmediate(function (word) { log('hidden: an immediate ran, ' + word) }, 'later')
      clearImmediate(setImmediate(function () { log('hidden: a cleared immediate ran') }))
      setImmediate(function () { require('electron').ipcRenderer.send('hidden-ready') })
    `)
    await until('the hidden page', () => errors.length > 0 || log.includes('main: the hidden page ran to its end'))

    expect(errors).toEqual([])
    expect(log).toEqual([
      'hidden: Buffer made 1 byte, global is this window, process.type is renderer',
      'hidden: an immediate ran, later',
      'main: the hidden page ran to its end'
    ])
    // The tab's own, but for `global`.
    for (const name of ['process', 'Buffer', 'setImmediate', 'clearImmediate']) expect([name, frame.global[name] === tab.global[name]]).toEqual([name, true])
    expect(frame.global.global).toBe(frame.global)
    expect(frame.global.global).not.toBe(tab.global.global)
  })

  it('tests the bytes a module made with `instanceof Uint8Array`, and hands a module bytes it made itself', async () => {
    const { log, errors } = await start(`
      var id = require('crypto').randomBytes(20)
      if (!(id instanceof Uint8Array)) throw new TypeError('the id a module made is not a Uint8Array')
      log('hidden: an id of ' + id.length + ' bytes is a Uint8Array, and its buffer an ArrayBuffer: ' + (id.buffer instanceof ArrayBuffer))
      var fs = require('fs')
      fs.writeFileSync('/orivon/app/made-here.bin', new Uint8Array([1, 2, 3]))
      fs.writeFileSync('/orivon/app/a-view.bin', new Uint8Array(new ArrayBuffer(8), 2, 4))
      try { fs.readFileSync('/orivon/app/none') } catch (error) { log('hidden: what a module threw is an Error: ' + (error instanceof Error) + ', code ' + error.code) }
      try { fs.writeFileSync('/orivon/app/text.bin', 'text') } catch (error) { log('hidden: and a TypeError: ' + (error instanceof TypeError)) }
      require('electron').ipcRenderer.send('hidden-ready')
    `)
    await until('the hidden page', () => errors.length > 0 || log.includes('main: the hidden page ran to its end'))

    expect(errors).toEqual([])
    expect(log).toEqual([
      'hidden: an id of 20 bytes is a Uint8Array, and its buffer an ArrayBuffer: true',
      'fs: wrote 3 bytes to /orivon/app/made-here.bin',
      'fs: wrote 4 bytes to /orivon/app/a-view.bin',
      'hidden: what a module threw is an Error: true, code ENOENT',
      'hidden: and a TypeError: true',
      'main: the hidden page ran to its end'
    ])
  })
})
