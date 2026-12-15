// An app shaped as WebTorrent is: a hidden window runs the engine, and each time a torrent moves on it sends the main
// window its progress through main, holding the torrent's `BitField`, an instance of the engine's own class. In
// Electron the send copies the instance as its plain data and the engine goes on: it verifies, becomes ready and starts
// discovery. The send is called inside the torrent's `metadata` listener, so a send that threw would stop the engine
// there. The app is started as a build starts it (`support/two-windows.ts`), the tab and the frame each a realm of its
// own.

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

/** Main, as WebTorrent's: the main window and the engine's hidden one, and each message of the engine passed on to the main window. */
const MAIN = `
const { app, BrowserWindow, ipcMain } = require('electron')
const windows = {}
app.whenReady().then(() => {
  windows.main = new BrowserWindow({ width: 400, height: 300 })
  windows.main.loadFile('index.html')
  windows.webtorrent = new BrowserWindow({ show: false, width: 150, height: 150 })
  windows.webtorrent.loadFile('hidden.html')
  for (const channel of ['wt-progress', 'wt-ready']) {
    ipcMain.on(channel, (event, ...args) => { windows.main.webContents.send(channel, ...args) })
  }
})
`

/** The engine: a torrent whose metadata arrives, then verifies, becomes ready and starts discovery, sending its progress on each step. */
const HIDDEN = `
const { ipcRenderer } = require('electron')
const EventEmitter = require('events')

class BitField {
  constructor (bits) { this.grow = 8; this.buffer = new Uint8Array(Math.ceil(bits / 8)) }
  get (index) { return (this.buffer[index >> 3] & (128 >> (index % 8))) !== 0 }
  set (index) { this.buffer[index >> 3] |= 128 >> (index % 8) }
}

class Torrent extends EventEmitter {
  constructor (infoHash) {
    super()
    Object.assign(this, { infoHash, bitfield: null, verified: false, ready: false, discovery: false })
  }
  onMetadata () {
    this.bitfield = new BitField(16)
    this.emit('metadata')
    this.bitfield.set(0)
    this.verified = true
    this.ready = true
    this.emit('ready')
    this.discovery = true
    this.emit('discovery')
  }
}

const torrent = new Torrent('6a9759bffd5c0af65319979fb7832189f4f3c35d')
const progress = () => ({ torrents: [{ infoHash: torrent.infoHash, ready: torrent.ready, bitfield: torrent.bitfield }], hasActiveTorrents: true })
torrent.on('metadata', () => { ipcRenderer.send('wt-progress', progress()) })
torrent.on('ready', () => { ipcRenderer.send('wt-ready', torrent.infoHash) })
torrent.on('discovery', () => { ipcRenderer.send('wt-progress', progress()) })

setTimeout(() => {
  let stopped = null
  try { torrent.onMetadata() } catch (error) { stopped = error.message }
  window.engine = { verified: torrent.verified, ready: torrent.ready, discovery: torrent.discovery, stopped }
}, 0)
`

/** The main window's page: what reaches it, as WebTorrent's renderer reads it. */
const TAB = `
const { ipcRenderer } = require('electron')
const heard = window.heard = []
const plain = (value) => Object.getPrototypeOf(Object.getPrototypeOf(value)) === null && !('get' in value)
ipcRenderer.on('wt-progress', (event, progress) => {
  const [torrent] = progress.torrents
  heard.push({ channel: 'wt-progress', ready: torrent.ready, plain: plain(torrent.bitfield), bytes: Array.from(torrent.bitfield.buffer) })
})
ipcRenderer.on('wt-ready', (event, infoHash) => { heard.push({ channel: 'wt-ready', infoHash }) })
`

const held = (src: string): string => `<script type="orivon/held" data-orivon-type="classic" src="${src}"></script>`
const TAB_PAGE = `<!doctype html><html><head><title>WebTorrent</title>${held('tab.js')}</head><body></body></html>`
const HIDDEN_PAGE = `<!doctype html><html><head><title>Engine</title>${held('hidden.js')}</head><body></body></html>`

let app: TwoWindows | undefined
let engine: Record<string, unknown> = {}
let heard: unknown[] = []

beforeAll(async () => {
  const scripts = await buildScripts()
  const bundles = await appBundles({
    'main.js': { source: MAIN, role: 'main' },
    'hidden.js': { source: HIDDEN, role: 'page' },
    'tab.js': { source: TAB, role: 'page' }
  })
  const files = { 'orivon-electron/main.js': bundles['main.js'] ?? '', 'hidden.js': bundles['hidden.js'] ?? '', 'tab.js': bundles['tab.js'] ?? '' }
  app = await openTwoWindows(CONFIG, scripts, { tab: TAB_PAGE, frame: HIDDEN_PAGE }, files)
  const frame = app.frame.view as unknown as { engine?: Record<string, unknown> }
  const tab = app.tab.view as unknown as { heard?: unknown[] }
  await within('the engine and the main window', 60_000, () => (frame.engine !== undefined && (tab.heard?.length ?? 0) >= 3) || (app?.errors.length ?? 0) > 0 || frame.engine?.stopped != null)
  engine = frame.engine ?? {}
  heard = tab.heard ?? []
}, 240_000)

afterAll(async () => {
  await app?.frame.close()
  await app?.tab.close()
})

describe('a hidden window\'s engine that sends its progress with an instance of its own class', () => {
  it('keeps running: the send inside the metadata listener returns, and the torrent verifies, becomes ready and starts discovery', () => {
    expect(app?.errors).toEqual([])
    expect(engine).toEqual({ verified: true, ready: true, discovery: true, stopped: null })
  })

  it('the main window gets each progress through main, the BitField as its plain data at the moment it was sent', () => {
    expect(heard).toEqual([
      { channel: 'wt-progress', ready: false, plain: true, bytes: [0, 0] },
      { channel: 'wt-ready', infoHash: '6a9759bffd5c0af65319979fb7832189f4f3c35d' },
      { channel: 'wt-progress', ready: true, plain: true, bytes: [0b10000000, 0] }
    ])
  })
})
