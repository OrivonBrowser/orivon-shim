// What a hidden window's page hands the browser, and what the browser hands back, when each is a platform object or
// a value whose class the other side checks. The browser checks the values of a call with the classes of the tab's
// own realm, as `support/browser-net.ts` does for the tab's `orivon`; the page of a hidden window runs in a frame, a
// realm of its own, so a value it makes is another realm's until it crosses (`realm-crossing.ts`).
//
// The audit, one row each (the page records `true` where its call and what it gets back are as in a tab):
// - `orivon.net.connect` and `connectSecure` take `signal` and refuse any that is not an `AbortSignal` of the tab; the
//   dial of `net.connect` and `tls.connect` hands each its own, so a socket abandoned while it dials aborts the tab's;
// - `orivon.fetch` takes `init.signal` by the same rule;
// - a file stream takes `Uint8Array` chunks of the tab;
// - what comes back (a socket's chunks, errors, streams) is the frame's own, where the page checks it by its realm.
//
// The app is started as a build starts it (`support/two-windows.ts`), the tab given the browser's `orivon.net`.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import { BROWSER_NET, ECHO, HOLD } from './support/browser-net.js'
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
const net = require('net')
const tls = require('tls')

const tab = window.parent
const rows = {}
const row = async (name, probe) => {
  try { rows[name] = await probe() } catch (error) { rows[name] = 'threw ' + (error && error.message) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (ready, ms = 1500) => {
  for (let waited = 0; !ready(); waited += 10) {
    if (waited >= ms) return false
    await sleep(10)
  }
  return true
}
const once = (socket, event) => new Promise((resolve, reject) => { socket.once(event, resolve); socket.once('error', reject) })
const dials = () => tab.loopback.dials

/** Dials, waits for the dial to reach the tab, destroys the socket, and answers the tab's record of it. */
const abandoned = async (connect) => {
  const before = dials().length
  const socket = connect()
  socket.on('error', () => {})
  if (!(await until(() => dials().length > before))) return null
  const record = dials()[before]
  socket.destroy()
  await until(() => record.ended !== null)
  return record
}

;(async () => {
  let plain
  await row('net.connect reaches a loopback server', async () => {
    const socket = net.connect(${String(ECHO)}, '127.0.0.1')
    await once(socket, 'connect')
    const answer = once(socket, 'data')
    socket.write(Buffer.from('ab'))
    plain = await answer
    socket.destroy()
    return true
  })
  await row('what the server answers arrives', () => String(plain) === 'echo:ab')
  await row("a socket's chunks are a Buffer and a Uint8Array of the page", () => plain instanceof Uint8Array && Buffer.isBuffer(plain))

  let secure
  await row('tls.connect reaches a loopback server', async () => {
    const socket = tls.connect({ host: '127.0.0.1', port: ${String(ECHO)} })
    await once(socket, 'secureConnect')
    const answer = once(socket, 'data')
    socket.write('cd')
    secure = await answer
    const authorized = socket.authorized
    socket.destroy()
    return authorized
  })
  await row('what the server answers a secure socket arrives', () => String(secure) === 'echo:cd')

  await row("destroying a socket while it dials aborts the tab's signal", async () => {
    const record = await abandoned(() => net.connect(${String(HOLD)}, '127.0.0.1'))
    return record !== null && record.ended !== null && record.listening === false
  })
  await row("destroying a tls socket while it dials aborts the tab's signal", async () => {
    const record = await abandoned(() => tls.connect({ host: '127.0.0.1', port: ${String(HOLD)} }))
    return record !== null && record.ended !== null && record.secure === true && record.listening === false
  })
  await row("the reason of an abandoned dial is the tab's own AbortError", async () => {
    const record = await abandoned(() => net.connect(${String(HOLD)}, '127.0.0.1'))
    return record !== null && record.ended !== null && record.ended.reason instanceof tab.DOMException && record.ended.reason.name === 'AbortError'
  })

  await row("a signal the page aborts while its call dials aborts the tab's, with the page's reason", async () => {
    const before = dials().length
    const controller = new AbortController()
    const call = orivon.net.connect({ host: '127.0.0.1', port: ${String(HOLD)}, signal: controller.signal }).then(() => null, (error) => error)
    if (!(await until(() => dials().length > before))) return 'the call never reached the tab'
    controller.abort(new Error('stop'))
    const error = await call
    const ended = dials()[before].ended
    return error instanceof Error && error.code === 'closed' && ended !== null && ended.reason instanceof tab.Error && ended.reason.message === 'stop'
  })
  await row('a signal aborted before the call reaches the tab aborted, with its reason', async () => {
    const before = dials().length
    const controller = new AbortController()
    controller.abort(new Error('early'))
    const error = await orivon.net.connectSecure({ host: '127.0.0.1', port: ${String(ECHO)}, signal: controller.signal }).then(() => null, (failure) => failure)
    const call = dials()[before]
    return error instanceof Error && error.code === 'closed' && call !== undefined && call.atCall.aborted === true && call.atCall.reason instanceof tab.Error && call.atCall.reason.message === 'early'
  })
  await row('a dial that fails is an Error of the page with the browser code', async () => {
    const error = await orivon.net.connect({ host: '127.0.0.1', port: 9 }).then(() => null, (failure) => failure)
    return error instanceof Error && error.code === 'unreachable' && error.platformCode === 'ECONNREFUSED'
  })

  await row("orivon.fetch takes the page's signal and its answer reads", async () => {
    const response = await orivon.fetch('https://example.test/a', { signal: new AbortController().signal })
    return response.status === 200 && (await response.text()) === 'fetched https://example.test/a'
  })
  await row("orivon.fetch with a signal the page aborted is refused as closed, not as invalid", async () => {
    const controller = new AbortController()
    controller.abort()
    const error = await orivon.fetch('https://example.test/b', { signal: controller.signal }).then(() => null, (failure) => failure)
    return error instanceof Error && error.code === 'closed'
  })

  await row("a file stream takes the page's bytes, a Buffer among them", async () => {
    const file = await orivon.fs.open('w.bin', 'w')
    const writer = file.writable().getWriter()
    await writer.write(new Uint8Array([1, 2]))
    await writer.write(Buffer.from([3]))
    await writer.close()
    return tab.loopback.written.get('w.bin').join() === '1,2,3'
  })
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
  app = await openTwoWindows(CONFIG, scripts, { tab: TAB_PAGE, frame: HIDDEN_PAGE }, files, [BROWSER_NET])
  const view = app.frame.view as unknown as { rows?: Record<string, unknown> }
  await within('the rows of the hidden page', 60_000, () => view.rows !== undefined || (app?.errors.length ?? 0) > 0)
  expect(app.errors).toEqual([])
  rows = view.rows ?? {}
}, 240_000)

afterAll(async () => {
  await app?.frame.close()
  await app?.tab.close()
})

/** Every row the hidden page records: each holds in a tab, and here. */
const ROWS: readonly string[] = [
  'net.connect reaches a loopback server',
  'what the server answers arrives',
  "a socket's chunks are a Buffer and a Uint8Array of the page",
  'tls.connect reaches a loopback server',
  'what the server answers a secure socket arrives',
  "destroying a socket while it dials aborts the tab's signal",
  "destroying a tls socket while it dials aborts the tab's signal",
  "the reason of an abandoned dial is the tab's own AbortError",
  "a signal the page aborts while its call dials aborts the tab's, with the page's reason",
  'a signal aborted before the call reaches the tab aborted, with its reason',
  'a dial that fails is an Error of the page with the browser code',
  "orivon.fetch takes the page's signal and its answer reads",
  'orivon.fetch with a signal the page aborted is refused as closed, not as invalid',
  "a file stream takes the page's bytes, a Buffer among them"
]

/** The rows that fail before a value of the frame crosses as the tab's own. */
const RED = new Set<string>([
  'net.connect reaches a loopback server',
  'what the server answers arrives',
  "a socket's chunks are a Buffer and a Uint8Array of the page",
  'tls.connect reaches a loopback server',
  'what the server answers a secure socket arrives',
  "destroying a socket while it dials aborts the tab's signal",
  "destroying a tls socket while it dials aborts the tab's signal",
  "the reason of an abandoned dial is the tab's own AbortError",
  "a signal the page aborts while its call dials aborts the tab's, with the page's reason",
  'a signal aborted before the call reaches the tab aborted, with its reason',
  "orivon.fetch takes the page's signal and its answer reads",
  'orivon.fetch with a signal the page aborted is refused as closed, not as invalid'
])

describe('a hidden window hands the browser values of the tab, as the page of a tab does', () => {
  for (const name of ROWS) (RED.has(name) ? it.fails : it)(name, () => { expect(rows[name]).toBe(true) })

  it('records every row', () => {
    expect(Object.keys(rows).sort()).toEqual([...ROWS].sort())
  })
})

interface TabOrivon {
  readonly net: { connect: (options: unknown) => Promise<unknown> }
  readonly fs: { open: (path: string, flags: string) => Promise<{ writable: () => WritableStream }> }
}

/** The tab's own `orivon`, as its page code calls it. */
const tabOrivon = (): TabOrivon => (app?.tab.view as unknown as { orivon: TabOrivon }).orivon

describe("the tab's orivon refuses a value of another realm, as the browser does", () => {
  it('a signal of the frame', async () => {
    const foreign = new (app?.frame.view as unknown as { AbortController: typeof AbortController }).AbortController().signal
    await expect(tabOrivon().net.connect({ host: '127.0.0.1', port: ECHO, signal: foreign })).rejects.toMatchObject({ code: 'invalid', message: 'orivon: signal must be an AbortSignal' })
  })

  it("a signal of the tab's own", async () => {
    const own = new (app?.tab.view as unknown as { AbortController: typeof AbortController }).AbortController().signal
    const socket = await tabOrivon().net.connect({ host: '127.0.0.1', port: ECHO, signal: own }) as { close: () => Promise<void> }
    await socket.close()
  })

  it('a chunk of the frame for a file stream', async () => {
    const file = await tabOrivon().fs.open('x.bin', 'w')
    const writer = file.writable().getWriter()
    const foreign = new (app?.frame.view as unknown as { Uint8Array: typeof Uint8Array }).Uint8Array(2)
    await expect(writer.write(foreign)).rejects.toMatchObject({ code: 'invalid', message: 'orivon: a file stream writes Uint8Array chunks' })
  })
})
