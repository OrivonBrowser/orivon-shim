// A hidden page built for Node, in a document. The page of a later window runs in a frame of the tab, and its script
// was bundled as the tab's was: it reads Node's globals bare at its top. Every part is the package's own, started by
// the boot; `support/hidden-page.ts` is the app tab and the browser's part in a frame, and each window of the test
// DOM is a realm with every built-in class of its own, as a browser's tab and frame are.
//
// What the frame's modules make, and what it finds of them with `instanceof`, is `hidden-own-modules.test.ts`'s: there
// the runtime script a build places runs in each window's own realm.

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

/** Main: it opens the main window and the hidden one, and hears the hidden page say it ran to its end. */
const MAIN = `(() => {
  const runtime = ${RUNTIME_GLOBAL}.runtime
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
    // Each the frame's own, as each renderer of Electron has its own.
    for (const name of ['process', 'Buffer', 'setImmediate', 'clearImmediate', 'global']) expect([name, typeof frame.global[name], frame.global[name] === tab.global[name]]).toEqual([name, expect.stringMatching(/^(object|function)$/), false])
    expect(frame.global.global).toBe(frame.global)
    expect(Object.getOwnPropertyDescriptor(frame.global, 'Buffer')).toMatchObject({ writable: true, configurable: true, enumerable: false })
    // The frame's `process.env` began as a copy of the tab's.
    expect(frame.global.process?.env).toEqual(tab.global.process?.env)
    expect(frame.global.process?.env).not.toBe(tab.global.process?.env)
  })
})
