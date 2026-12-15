// What a hidden window's page finds of the values around it, against what the page of a second window finds in
// Electron, where each window is a renderer with a Node environment of its own: its own `Array`, `Object`,
// `Promise`, `Uint8Array` and `Error`, its own copy of every module it requires, and its own `process`. So there, a
// value a module hands the page is of the page's realm, and `instanceof` holds for it.
//
// The app is started as a build starts it (`support/two-windows.ts`): the package's own boot and runtime script, main
// and the hidden page bundled with the modules shared, and the tab and the frame each a realm of its own. The hidden
// page records each row as Electron would answer it, `true`, and the test reads the rows once.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { appBundles, buildScripts, openTwoWindows, within, type TwoWindows } from './support/two-windows.js'

const APP = '/orivon/app/.orivon/install/app'
const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'index.html', hidden: false, require: false }, { path: 'hidden.html', hidden: true, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: APP
}

const MAIN = `
const { app, BrowserWindow } = require('electron')
app.whenReady().then(() => {
  new BrowserWindow({ width: 400, height: 300 }).loadFile('index.html')
  new BrowserWindow({ show: false, width: 150, height: 150 }).loadFile('hidden.html')
})
`

/** The hidden page: every row it records, then `window.rows`. A row that throws records the error's message. */
const HIDDEN = `
const assert = require('assert')
const crypto = require('crypto')
const EventEmitter = require('events')
const fs = require('fs')
const os = require('os')
const path = require('path')
const timers = require('timers/promises')
const remote = require('@electron/remote')

const tab = window.parent
const rows = {}
const row = async (name, probe) => {
  try { rows[name] = await probe() } catch (error) { rows[name] = 'threw ' + (error && error.message) }
}

;(async () => {
  await row('an array a module returns is an Array', () => os.cpus() instanceof Array)
  await row('a plain object a module returns is an Object', () => path.parse('/a/b.c') instanceof Object)
  await row('a promise a module returns is a Promise', () => timers.setTimeout(0) instanceof Promise)
  await row("the page's modules are its own", () => require('path') !== tab.__orivonElectron.runtime.require('path'))
  await row("the page's process is its own", () => process !== tab.process)
  await row('the page is a renderer of Electron 44', () => process.versions.electron === '44.0.0' && process.type === 'renderer')
  await row("the page's bytes are Objects", () => new Uint8Array(2) instanceof Object)
  await row("a change of the page's Uint8Array is not the tab's", () => {
    Uint8Array.prototype.pageMark = 1
    try { return new tab.Uint8Array(1).pageMark === undefined } finally { delete Uint8Array.prototype.pageMark }
  })
  await row('an array the remote module answers is an Array', () => remote.BrowserWindow.getAllWindows() instanceof Array)
  await row('bytes a module makes are a Uint8Array', () => crypto.randomBytes(8) instanceof Uint8Array && Buffer.from('e') instanceof Uint8Array)
  await row("a module takes the page's bytes", () => Buffer.concat([new Uint8Array([1]), Buffer.from('a')]).length === 2)
  await row('an error a module throws is a TypeError and an Error', () => {
    try { path.join(1) } catch (error) { return error instanceof TypeError && error instanceof Error }
    return false
  })
  await row("a module's assert.throws takes the page's TypeError", () => { assert.throws(() => null.x, TypeError); return true })
  await row("a module throws the page's own error as it is", () => {
    const mine = new Error('mine')
    try { new EventEmitter().emit('error', mine) } catch (error) { return error === mine }
    return false
  })
  await row('bytes fs reads are a Uint8Array', async () => (await fs.promises.readFile('/orivon/app/a.bin')) instanceof Uint8Array)
  await row('an error fs rejects with is an Error', () => fs.promises.readFile('/orivon/app/none').then(() => false, (error) => error instanceof Error && error.code === 'ENOENT'))
  await row('bytes orivon answers are a Uint8Array', async () => (await orivon.fs.readFile('a.bin')) instanceof Uint8Array)
  await row('an error orivon rejects with is an Error', () => orivon.fs.readFile('none').then(() => false, (error) => error instanceof Error && error.code === 'notFound'))
  window.rows = rows
})()
`

const TAB_PAGE = '<!doctype html><html><head><title>Main</title></head><body></body></html>'
const HIDDEN_PAGE = '<!doctype html><html><head><title>Hidden</title><script type="orivon/held" data-orivon-type="classic" src="hidden.js"></script></head><body></body></html>'

let app: TwoWindows | undefined
let rows: Record<string, unknown> = {}

beforeAll(async () => {
  const scripts = await buildScripts()
  const bundles = await appBundles({ 'main.js': { source: MAIN, role: 'main' }, 'hidden.js': { source: HIDDEN, role: 'page' } })
  const files = { 'orivon-electron/main.js': bundles['main.js'] ?? '', 'hidden.js': bundles['hidden.js'] ?? '' }
  app = await openTwoWindows(CONFIG, scripts, { tab: TAB_PAGE, frame: HIDDEN_PAGE }, files)
  const view = app.frame.view as unknown as { rows?: Record<string, unknown> }
  await within('the rows of the hidden page', 60_000, () => view.rows !== undefined || (app?.errors.length ?? 0) > 0)
  expect(app.errors).toEqual([])
  rows = view.rows ?? {}
}, 240_000)

afterAll(async () => {
  await app?.frame.close()
  await app?.tab.close()
})

/** Each row and whether it holds here: every one holds in Electron. */
const ROWS: ReadonlyArray<readonly [string, boolean]> = [
  ['an array a module returns is an Array', false],
  ['a plain object a module returns is an Object', false],
  ['a promise a module returns is a Promise', false],
  ["the page's modules are its own", false],
  ["the page's process is its own", false],
  ['the page is a renderer of Electron 44', true],
  ["the page's bytes are Objects", false],
  ["a change of the page's Uint8Array is not the tab's", false],
  ['an array the remote module answers is an Array', false],
  ['bytes a module makes are a Uint8Array', true],
  ["a module takes the page's bytes", true],
  ['an error a module throws is a TypeError and an Error', true],
  ["a module's assert.throws takes the page's TypeError", true],
  ["a module throws the page's own error as it is", true],
  ['bytes fs reads are a Uint8Array', true],
  ['an error fs rejects with is an Error', true],
  ['bytes orivon answers are a Uint8Array', true],
  ['an error orivon rejects with is an Error', true]
]

describe('the page of a hidden window, as the page of a second window of Electron', () => {
  for (const [name, holds] of ROWS) {
    if (holds) it(name, () => { expect(rows[name]).toBe(true) })
    else it.fails(name, () => { expect(rows[name]).toBe(true) })
  }

  it('records every row', () => {
    expect(Object.keys(rows).sort()).toEqual(ROWS.map(([name]) => name).sort())
  })
})
