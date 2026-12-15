// What a hidden window's page and main send each other over IPC, against what two windows of Electron send: each
// argument and answer is copied as Electron's structured clone copies it, from the sender's own values, so an
// instance of a class arrives as a plain object of its own data, its methods gone, and a function throws Electron's
// error at the `send`. The app is started as a build starts it (`support/two-windows.ts`), the tab and the frame each
// a realm of its own; what main receives is made by the test's `structuredClone`, so which realm's classes a copy is
// made of is proven in a browser, not here.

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

/** Main: keeps what the hidden page sends in `globalThis.heard`, echoes an invoke, and answers `ask` with an instance of a class, then with a function. */
const MAIN = `
const { app, BrowserWindow, ipcMain } = require('electron')
const heard = globalThis.heard = {}
class Job {
  constructor () { this.data = new Uint8Array([1, 2]) }
  run () {}
}
app.whenReady().then(() => {
  new BrowserWindow({ width: 400, height: 300 }).loadFile('index.html')
  new BrowserWindow({ show: false, width: 150, height: 150 }).loadFile('hidden.html')
  ipcMain.on('progress', (event, progress) => { heard.progress = progress })
  ipcMain.handle('echo', (event, value) => value)
  ipcMain.on('ask', (event) => {
    event.reply('job', new Job())
    try { event.reply('job', () => {}) } catch (error) { heard.replyRefused = error.message }
  })
})
`

/** The hidden page: sends a progress message holding an instance of its own class, as WebTorrent's does, and records what each send did and what came back in `window.record`. */
const HIDDEN = `
const { ipcRenderer } = require('electron')
class BitField {
  constructor (bits) { this.grow = 8; this.buffer = new Uint8Array(bits / 8) }
  get (index) { return (this.buffer[index >> 3] & (128 >> (index % 8))) !== 0 }
}
const field = new BitField(16)
field.buffer[0] = 0b10100000
const record = {}
const tried = (run) => {
  try { run(); return 'sent' } catch (error) { return { message: error.message, isError: error instanceof Error } }
}
const plain = (value) => ({
  object: Object.getPrototypeOf(value) === Object.prototype,
  method: typeof value.get,
  bytes: value.buffer instanceof Uint8Array ? Array.from(value.buffer) : String(value.buffer)
})
record.progress = tried(() => ipcRenderer.send('progress', { bitfield: field, again: field, bytes: Buffer.from('ab'), when: new Date(5) }))
record.aFunction = tried(() => ipcRenderer.send('progress', { bitfield: field, done () {} }))
Promise.all([
  ipcRenderer.invoke('echo', { bitfield: field }).then((answer) => plain(answer.bitfield), (error) => 'rejected: ' + error.message),
  ipcRenderer.invoke('echo', () => {}).then(() => 'resolved', (error) => ({ message: error.message, isError: error instanceof Error })),
  new Promise((resolve) => {
    ipcRenderer.once('job', (event, job) => {
      resolve({ object: Object.getPrototypeOf(job) === Object.prototype, method: typeof job.run, bytes: job.data instanceof Uint8Array ? Array.from(job.data) : String(job.data) })
    })
    ipcRenderer.send('ask')
  })
]).then(([echo, echoAFunction, job]) => {
  Object.assign(record, { echo, echoAFunction, job })
  window.record = record
})
`

const TAB_PAGE = '<!doctype html><html><head><title>Main</title></head><body></body></html>'
const HIDDEN_PAGE = '<!doctype html><html><head><title>Hidden</title><script type="orivon/held" data-orivon-type="classic" src="hidden.js"></script></head><body></body></html>'

let app: TwoWindows | undefined
let record: Record<string, unknown> = {}
let heard: Record<string, any> = {}

beforeAll(async () => {
  const scripts = await buildScripts()
  const bundles = await appBundles({ 'main.js': { source: MAIN, role: 'main' }, 'hidden.js': { source: HIDDEN, role: 'page' } })
  const files = { 'orivon-electron/main.js': bundles['main.js'] ?? '', 'hidden.js': bundles['hidden.js'] ?? '' }
  app = await openTwoWindows(CONFIG, scripts, { tab: TAB_PAGE, frame: HIDDEN_PAGE }, files)
  const view = app.frame.view as unknown as { record?: Record<string, unknown> }
  await within('the record of the hidden page', 60_000, () => view.record !== undefined || (app?.errors.length ?? 0) > 0)
  expect(app.errors).toEqual([])
  record = view.record ?? {}
  heard = (app.tab.global as unknown as { heard?: Record<string, any> }).heard ?? {}
}, 240_000)

afterAll(async () => {
  await app?.frame.close()
  await app?.tab.close()
})

const tagOf = (value: unknown): string => Object.prototype.toString.call(value)
const notCloned = { message: 'An object could not be cloned.', isError: true }

describe('a hidden window\'s IPC, as a second window of Electron', () => {
  it('a message holding an instance of a class with a method and bytes is sent, and main gets its plain data', () => {
    expect(record.progress).toBe('sent')
    const { bitfield, again, bytes, when } = heard.progress ?? {}
    expect(Object.getPrototypeOf(Object.getPrototypeOf(bitfield))).toBeNull()
    expect('get' in bitfield).toBe(false)
    expect(Object.keys(bitfield)).toEqual(['grow', 'buffer'])
    expect([tagOf(bitfield.buffer), Array.from(bitfield.buffer as Uint8Array)]).toEqual(['[object Uint8Array]', [0b10100000, 0]])
    expect(again).toBe(bitfield)
    expect([tagOf(bytes), bytes.constructor.name, Array.from(bytes as Uint8Array)]).toEqual(['[object Uint8Array]', 'Uint8Array', [97, 98]])
    expect([tagOf(when), (when as Date).getTime()]).toEqual(['[object Date]', 5])
  })

  it('a message holding a function throws Electron\'s error at the send, an Error of the page\'s own', () => {
    expect(record.aFunction).toEqual(notCloned)
  })

  it('an invoke\'s argument and its answer are copies: the page gets back the plain data of its instance', () => {
    expect(record.echo).toEqual({ object: true, method: 'undefined', bytes: [0b10100000, 0] })
    expect(record.echoAFunction).toEqual(notCloned)
  })

  it('what main sends the page is copied too: an instance of main\'s class arrives as the page\'s plain object, and a function throws at main', () => {
    expect(record.job).toEqual({ object: true, method: 'undefined', bytes: [1, 2] })
    expect(heard.replyRefused).toBe('Failed to serialize arguments')
  })
})
