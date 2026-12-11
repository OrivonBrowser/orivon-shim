// The boot, in a document: the order of a start across main, the preload and the page's scripts; the gate; what is
// shown when an app stops before its first window; a main that opens none; a hidden frame; and the smallest whole
// app. The runtime script of each page is the real composition (`runtime.ts`) over the real IPC bus and app core, and
// over the fake window model or the real one. `support/held-page.ts` is the page and the browser around it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppCore } from '../app.js'
import { NO_WINDOW_MS, STILL_STARTING, WAITING, startBoot, type BootSteps } from '../boot.js'
import type { BootConfig } from '../boot-contract.js'
import { createWindowModel } from '../browser-window.js'
import { contextBridgeModule } from '../context-bridge.js'
import { STOPPED } from '../error-overlay.js'
import { installRecordPath, unpackingLine } from '../install-files.js'
import { createIpcBus } from '../ipc.js'
import { startSharedRuntime } from '../runtime.js'
import {
  BOOT_GLOBAL, HELD_LINK_REL, HELD_LINK_REL_ATTRIBUTE, RUNTIME_GLOBAL, type BootEnv, type FrameJoin, type ModuleFactory,
  type ProcessLike, type RealmGlobal, type RuntimeApi, type RuntimeFactories, type RuntimeGlobal
} from '../seams.js'
import type { Orivon } from '../../contracts/capability-api.js'
import { openPage, until, type HeldPage, type PageOptions } from './support/held-page.js'
import { fakeSite, memoryFs, packFiles, type MemoryFs, type Packed } from './support/packed-files.js'
import { fakeWindowModel } from './support/seam-fakes.js'
import { TOY_CLASSIC, TOY_MAIN, TOY_MODULE, TOY_ORDER, TOY_PAGE, TOY_PRELOAD, asBundle } from './support/toy-app.js'

const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: { url: 'orivon-electron/preload.js', format: 'iife' },
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: '/orivon/app/.orivon/install/app',
  mainDirname: '/orivon/app/.orivon/install/app'
}

/** `contextBridge` as far as a preload needs it here: the page and the preload share one world. */
const bridge: ModuleFactory = (parts) => ({
  contextBridge: { exposeInMainWorld: (key: string, api: unknown) => { parts.global[key] = api } }
})
const FACTORIES: RuntimeFactories = { ipc: createIpcBus, app: createAppCore, windows: fakeWindowModel, modules: [bridge] }
/** Every part as the package ships it. */
const REAL: RuntimeFactories = { ipc: createIpcBus, app: createAppCore, windows: createWindowModel, modules: [contextBridgeModule] }
const MODELS = [['the fake window model', FACTORIES], ['the window model and contextBridge of the package', REAL]] as const

/** The runtime script of a build: it composes the env the boot left and writes the runtime beside it. */
const RUNTIME = "log('runtime: env=' + (typeof __orivonElectron.env) + ' readyState=' + document.readyState); startRuntime()"

/** A main that opens one window, loads the page and writes down every event of the load. */
const MAIN = `
const { app, BrowserWindow } = __orivonElectron.runtime.require('electron')
log('main: evaluated readyState=' + document.readyState + ' type=' + __orivonElectron.runtime.process('main').type)
app.on('ready', () => { log('main: ready') })
app.whenReady().then(() => {
  log('main: whenReady')
  const win = new BrowserWindow({ backgroundColor: '#101010' })
  win.loadURL('app://bundle/index.html').then(() => { log('main: loadURL resolved') })
  for (const event of ['did-start-loading', 'dom-ready', 'did-frame-finish-load', 'did-finish-load', 'did-stop-loading']) win.webContents.once(event, () => { log('webContents: ' + event) })
  win.once('ready-to-show', () => { log('window: ready-to-show') })
})`

const PRELOAD = `
log('preload: readyState=' + document.readyState)
document.addEventListener('DOMContentLoaded', () => { log('preload: DOMContentLoaded') })`

const PAGE = `<!doctype html>
<html>
<head>
  <script type="orivon/held" data-orivon-type="classic" src="async.js" async></script>
  <script type="orivon/held" data-orivon-type="classic" src="classic.js"></script>
  <script type="orivon/held" data-orivon-type="classic">log('inline: readyState=' + document.readyState)</script>
  <script type="orivon/held" data-orivon-type="classic" src="deferred.js" defer></script>
  <script type="orivon/held" data-orivon-type="module" src="module.js"></script>
</head>
<body></body>
</html>`

const SITE: NonNullable<PageOptions['files']> = {
  'orivon-electron/runtime.js': RUNTIME,
  'orivon-electron/main.js': MAIN,
  'orivon-electron/preload.js': PRELOAD,
  'async.js': "log('async: readyState=' + document.readyState)",
  'classic.js': {
    after: 15,
    source: `
    log('classic: readyState=' + document.readyState)
    document.addEventListener('readystatechange', () => { log('page: readystatechange ' + document.readyState) })
    document.addEventListener('DOMContentLoaded', () => { log('page: DOMContentLoaded') })
    window.addEventListener('load', () => { log('page: load') })
    window.addEventListener('pageshow', () => { log('page: pageshow') })`
  },
  'deferred.js': { after: 15, source: "log('deferred: readyState=' + document.readyState)" },
  'module.js': "log('module: readyState=' + document.readyState)"
}

const pages: HeldPage[] = []

function realmProcess (): ProcessLike {
  return { type: 'renderer', versions: { node: '24.11.1' }, argv: [], execPath: '/orivon/app/.orivon/toy', env: {}, platform: 'linux' }
}

/** The slice of `orivon` a start reads: the grants for the gate, the manifest and the app's folder for the app core. */
function fakeOrivon (log: string[], grants: readonly string[]): Orivon {
  const app = {
    manifest: async () => {
      await new Promise((resolve) => { setTimeout(resolve, 10) })
      log.push('app: manifest fetched')
      return { orivonApiVersion: 0, id: 'com.example.toy', name: 'Toy', version: '1.0.0', entry: 'index.html', capabilities: {} }
    },
    grants: async () => grants.map((capability, at) => ({ id: String(at), origin: 'http://site.test', capability, patterns: [], grantedAt: 0 })),
    requestGrant: async () => false,
    onOpenUrl: () => () => {},
    requestSchemeHandler: async () => false,
    isSchemeHandler: async () => false
  }
  const fs = { mkdir: async () => {}, readFile: async (path: string) => { throw new Error(`no file at ${path}`) } }
  return { app, fs } as unknown as Orivon
}

interface Site {
  readonly held: HeldPage
  readonly log: string[]
  /** The runtime the page's runtime script started. */
  readonly runtime: () => RuntimeApi
}

/** A built page in an app tab: `orivon` with the grants given, `process`, and a runtime script that starts the real composition. */
async function site (options: Partial<PageOptions> & { grants?: readonly string[], orivon?: false, process?: false, without?: readonly string[], factories?: RuntimeFactories } = {}): Promise<Site> {
  const log: string[] = []
  const files = Object.fromEntries(Object.entries({ ...SITE, ...options.files }).filter(([path]) => options.without?.includes(path) !== true))
  const held = await openPage({ html: options.html ?? PAGE, ...options, files, log })
  pages.push(held)
  if (options.orivon !== false) held.global.orivon = fakeOrivon(log, options.grants ?? ['fs'])
  if (options.process !== false) held.global.process = realmProcess()
  Object.assign(held.view, { startRuntime: () => { startSharedRuntime(options.factories ?? FACTORIES, held.global) } })
  return { held, log, runtime: () => held.global[RUNTIME_GLOBAL]?.runtime as RuntimeApi }
}

function overlayText (held: HeldPage): string | undefined {
  return held.document.querySelector('[data-orivon-electron-overlay]')?.textContent ?? undefined
}

afterEach(async () => {
  vi.restoreAllMocks()
  for (const opened of pages.splice(0)) await opened.close()
})

describe('a start', () => {
  it.each(MODELS)('runs in one order: the hold, the identity, the runtime, the packed files, the app, main, ready, then the preload, the scripts and the events of a load (%s)', async (_name, factories) => {
    const { held, log } = await site({ factories })
    const steps: BootSteps = {
      install: (env) => { log.push(`install: stamp=${env.config.files?.stamp ?? ''} held=${String(env.page.held)} require=${typeof env.global[RUNTIME_GLOBAL]?.runtime?.require}`) },
      identity: (env) => { log.push(`identity: electron=${env.config.identity.electron} runtime=${typeof env.global[RUNTIME_GLOBAL]}`) }
    }
    const booted = startBoot(held.global, { ...CONFIG, files: { index: 'orivon-electron/files.json', stamp: 'a1' } }, steps)
    // The hold is in place as the boot returns, and nothing else has happened.
    expect(held.document.readyState).toBe('loading')
    expect(booted.env.page.held).toBe(true)
    expect(log).toEqual([])
    held.parsed()
    held.loaded()
    await until('the load', () => log.includes('main: loadURL resolved'))

    expect(log).toEqual([
      'identity: electron=44.0.0 runtime=undefined',
      'runtime: env=object readyState=loading',
      'install: stamp=a1 held=true require=function',
      'app: manifest fetched',
      'main: evaluated readyState=loading type=browser',
      'main: ready',
      'main: whenReady',
      'webContents: did-start-loading',
      'preload: readyState=loading',
      'async: readyState=loading',
      'classic: readyState=loading',
      'inline: readyState=loading',
      'page: readystatechange interactive',
      'deferred: readyState=interactive',
      'module: readyState=interactive',
      'preload: DOMContentLoaded',
      'page: DOMContentLoaded',
      'webContents: dom-ready',
      'window: ready-to-show',
      'page: readystatechange complete',
      'page: load',
      'page: pageshow',
      'webContents: did-frame-finish-load',
      'webContents: did-finish-load',
      'webContents: did-stop-loading',
      'main: loadURL resolved'
    ])
    expect(held.requested.slice(0, 3)).toEqual(['orivon-electron/runtime.js', 'orivon-electron/main.js', 'orivon-electron/preload.js'])
    expect(held.global[RUNTIME_GLOBAL]?.env).toBe(booted.env)
    expect(booted.env.page.held).toBe(false)
    // The bundles the boot ran left no element, and the window's colour went with the hold.
    expect(held.document.querySelectorAll('script')).toHaveLength(5)
    expect(held.document.querySelector('[data-orivon-electron-background]')).toBeNull()

    // An error with no caller left goes to the realm once the page is released, as an uncaught one does.
    const reportError = vi.fn()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    Object.assign(held.view, { reportError })
    const late = new Error('a listener failed in a task')
    booted.env.report(late)
    expect(reportError).toHaveBeenCalledWith(late)
    expect(error).not.toHaveBeenCalled()
    expect(overlayText(held)).toBeUndefined()
  })

  it('skips the files step when the config lists none, and starts once for a realm', async () => {
    const { held, log } = await site()
    const install = vi.fn()
    const first = startBoot(held.global, CONFIG, { install })
    expect(startBoot(held.global, CONFIG, { install })).toBe(first)
    held.parsed()
    held.loaded()
    await until('the load', () => log.includes('main: loadURL resolved'))
    expect(install).not.toHaveBeenCalled()
    expect(log.filter((line) => line.startsWith('runtime:') || line.startsWith('main: evaluated'))).toHaveLength(2)
  })

  it('imports an esm main and waits for it before ready', async () => {
    const realm = globalThis as { esmMain?: string[] }
    realm.esmMain = []
    const source = "globalThis.esmMain.push('main: start'); await new Promise((resolve) => setTimeout(resolve, 20)); globalThis.esmMain.push('main: end')"
    const { held } = await site({ files: { 'orivon-electron/runtime.js': 'startRuntime()' } })
    Object.assign(held.view, {
      startRuntime: () => { startSharedRuntime(FACTORIES, held.global).parts.app.app.on('ready', () => { realm.esmMain?.push('ready') }) }
    })
    await startBoot(held.global, { ...CONFIG, main: { url: `data:text/javascript,${encodeURIComponent(source)}`, format: 'esm' } }).done
    expect(realm.esmMain).toEqual(['main: start', 'main: end', 'ready'])
    delete realm.esmMain
  })

  it('defines the boot global, a plain function that takes the config', async () => {
    const realm = globalThis as unknown as RealmGlobal
    expect(typeof realm[BOOT_GLOBAL]).toBe('function')
    expect(Object.getOwnPropertyDescriptor(realm, BOOT_GLOBAL)).toMatchObject({ writable: true, configurable: true })
  })
})

describe('the gate', () => {
  const GRANT = 'It starts over when the page is reloaded after the grant.'
  it.each([
    ['no orivon', { orivon: false }, 'it is not open in Orivon (it has no window.orivon). It starts when Orivon opens it.'],
    ['no process', { process: false }, `this Web3site has no process until its permissions are granted. ${GRANT}`],
    ['no grant of the app\'s files', { grants: ['tcp.connect'] }, `this Web3site has not been granted the fs permission. ${GRANT}`]
  ] as const)('with %s nothing runs, and the page stays held under one line', async (_name, options, why) => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { held, log } = await site(options)
    const steps = { install: vi.fn(), identity: vi.fn() }
    // What listened before the boot goes on hearing the document load: the browser learns of the site from it.
    const early: string[] = []
    held.document.addEventListener('DOMContentLoaded', () => { early.push('DOMContentLoaded') })
    held.view.addEventListener('load', () => { early.push('load') })
    const booted = startBoot(held.global, { ...CONFIG, files: { index: 'orivon-electron/files.json', stamp: 'a1' } }, steps)
    held.parsed()
    held.loaded()
    await booted.done

    expect(early).toEqual(['DOMContentLoaded', 'load'])
    // Word for word the first sentence of the visitor page that holds a built Web3site for its permissions.
    expect(overlayText(held)).toBe('This Web3site is waiting for its permissions')
    expect(WAITING).toBe('This Web3site is waiting for its permissions')
    expect(held.document.querySelector('[data-orivon-electron-overlay]')?.getAttribute('data-orivon-electron-overlay')).toBe('notice')
    expect(booted.env.page.held).toBe(true)
    expect(held.document.readyState).toBe('loading')
    expect(held.requested).toEqual([])
    expect(log).toEqual([])
    expect(steps.install).not.toHaveBeenCalled()
    expect(steps.identity).not.toHaveBeenCalled()
    expect(held.global[RUNTIME_GLOBAL]).toBeUndefined()
    expect(held.document.querySelectorAll('script[type="orivon/held"]')).toHaveLength(5)
    expect(info.mock.calls).toEqual([[`__orivonElectronBoot: the page is held, for ${why}`]])
  })
})

describe('the links that fetch the held scripts', () => {
  /** A built page: a held link ahead of each held script, beside a link of the page's own and two the boot leaves alone. */
  const html = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="style.css">
  <link rel="orivon/held" data-orivon-rel="preload" as="script" href="classic.js">
  <script type="orivon/held" data-orivon-type="classic" src="classic.js"></script>
  <link rel="orivon/held" href="unmarked.js">
  <link rel="preload" data-orivon-rel="modulepreload" as="script" href="other.js">
</head>
<body>
  <link rel="orivon/held" data-orivon-rel="modulepreload" href="module.js">
  <script type="orivon/held" data-orivon-type="module" src="module.js"></script>
</body>
</html>`
  const HELD = 'style.css:stylesheet classic.js:orivon/held unmarked.js:orivon/held other.js:preload module.js:orivon/held'
  const PUT_BACK = 'style.css:stylesheet classic.js:preload unmarked.js:orivon/held other.js:preload module.js:modulepreload'
  const LATE = '<link rel="orivon/held" data-orivon-rel="preload" as="script" href="late.js">'

  /** Lets the tasks and the observers that are due run. */
  const settle = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 10) }) }
  const rels = (held: HeldPage): string =>
    Array.from(held.document.querySelectorAll('link')).map((link) => `${link.getAttribute('href') ?? ''}:${link.getAttribute('rel') ?? ''}`).join(' ')
  /** Each `rel` the page's links are given, in the order given. */
  function relsGiven (held: HeldPage): string[] {
    const given: string[] = []
    new held.view.MutationObserver((records) => {
      for (const { target } of records) given.push(`${(target as Element).getAttribute('href') ?? ''}:${(target as Element).getAttribute('rel') ?? ''}`)
    }).observe(held.document, { subtree: true, attributeFilter: ['rel'] })
    return given
  }

  it('are the rel and the attribute a build writes', () => {
    expect([HELD_LINK_REL, HELD_LINK_REL_ATTRIBUTE]).toEqual(['orivon/held', 'data-orivon-rel'])
  })

  it('stay held while the gate holds the page', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const { held } = await site({ html, grants: [] })
    const given = relsGiven(held)
    const booted = startBoot(held.global, CONFIG)
    held.parsed()
    held.loaded()
    await booted.done
    await settle()
    expect(overlayText(held)).toBe(WAITING)
    expect(rels(held)).toBe(HELD)
    expect(given).toEqual([])
  })

  it('are put back in document order once the gate has passed, before the identity and main, and so are the ones the parser adds later', async () => {
    const { held, log } = await site({ html, files: { 'orivon-electron/main.js': "log('main: ' + links())" } })
    Object.assign(held.view, { links: () => rels(held) })
    const given = relsGiven(held)
    const booted = startBoot(held.global, CONFIG, { identity: () => { log.push(`identity: ${rels(held)}`) } })
    expect(rels(held)).toBe(HELD)
    await booted.done
    expect(log).toEqual([`identity: ${PUT_BACK}`, 'runtime: env=object readyState=loading', 'app: manifest fetched', `main: ${PUT_BACK}`])
    expect(given).toEqual(['classic.js:preload', 'module.js:modulepreload'])

    // The parser is still at work: a held link it adds now is put back too.
    held.document.body.insertAdjacentHTML('beforeend', LATE)
    await until('the late link', () => held.document.querySelector('link[href="late.js"]')?.getAttribute('rel') === 'preload')
    held.parsed()
    held.loaded()
  })

  it('are put back in a hidden frame as it joins the tab\'s runtime, and so are the ones its parser adds later', async () => {
    const tab = await site()
    const seat: RuntimeGlobal = { env: {} as BootEnv, runtime: null }
    tab.held.global[RUNTIME_GLOBAL] = { env: {} as BootEnv, runtime: { adopt: () => seat } as unknown as RuntimeApi }
    const frame = await openPage({ html, url: 'http://site.test/worker.html' })
    pages.push(frame)
    const frameView = frame.view
    Object.defineProperty(frameView, 'parent', { configurable: true, value: tab.held.global })

    startBoot(frame.global, { ...CONFIG, pages: [{ path: 'index.html', hidden: false, require: false }, { path: 'worker.html', hidden: true, require: false }] })
    expect(frame.global[RUNTIME_GLOBAL]).toBe(seat)
    expect(rels(frame)).toBe(PUT_BACK)
    frame.document.body.insertAdjacentHTML('beforeend', LATE)
    await until('the late link', () => frame.document.querySelector('link[href="late.js"]')?.getAttribute('rel') === 'preload')
  })

  it('are left alone once a window has loaded the page', async () => {
    const { held, log, runtime } = await site({ html, files: { 'orivon-electron/main.js': "log('main: evaluated')" } })
    await startBoot(held.global, CONFIG).done
    held.parsed()
    held.loaded()
    await new (runtime().parts.windows.BrowserWindow)({}).loadURL('app://bundle/index.html')
    expect(log.slice(-2)).toEqual(['page: load', 'page: pageshow'])
    held.document.body.insertAdjacentHTML('beforeend', LATE)
    await settle()
    expect(held.document.querySelector('link[href="late.js"]')?.getAttribute('rel')).toBe('orivon/held')
  })
})

describe('an app that stops before its first window', () => {
  it('main that throws is shown over the held page with its stack, and ready does not fire', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const main = `
      const { app } = __orivonElectron.runtime.require('electron')
      app.on('ready', () => { log('main: ready') })
      function openDatabase () { throw new TypeError('the database is not there') }
      openDatabase()
      log('main: after the throw')`
    const { held, log } = await site({ files: { 'orivon-electron/main.js': main } })
    const booted = startBoot(held.global, CONFIG)
    held.parsed()
    held.loaded()
    await booted.done

    const shown = overlayText(held) ?? ''
    expect(shown).toContain(STOPPED)
    expect(shown).toContain('TypeError: the database is not there')
    expect(shown).toContain('at openDatabase')
    expect(held.document.querySelector('[data-orivon-electron-overlay]')?.getAttribute('data-orivon-electron-overlay')).toBe('error')
    expect(log).toEqual(['runtime: env=object readyState=loading', 'app: manifest fetched'])
    expect(booted.env.page.held).toBe(true)
    expect(held.document.readyState).toBe('loading')
    expect(held.document.querySelectorAll('script[type="orivon/held"]')).toHaveLength(5)
    expect(error).toHaveBeenCalledTimes(1)
  })

  it('a rejection main leaves unhandled and app.quit() are shown, and a window that loads later starts the page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const main = `
      const { app, BrowserWindow } = __orivonElectron.runtime.require('electron')
      app.whenReady().then(() => { app.quit() })
      window.openLate = () => new BrowserWindow({}).loadURL('app://bundle/index.html')`
    const { held, log } = await site({ files: { 'orivon-electron/main.js': main } })
    const booted = startBoot(held.global, CONFIG)
    held.parsed()
    held.loaded()
    await booted.done
    await until('app.quit()', () => overlayText(held) !== undefined)
    held.view.dispatchEvent(Object.assign(new held.view.Event('unhandledrejection'), { reason: new RangeError('the settings file is too long') }))

    const shown = overlayText(held) ?? ''
    expect(shown).toContain('ElectronShimError: app.quit() was called before the app\'s first window loaded.')
    expect(shown).toContain('RangeError: the settings file is too long')
    expect(booted.env.page.held).toBe(true)

    await (held.view as unknown as { openLate: () => Promise<void> }).openLate()
    expect(overlayText(held)).toBeUndefined()
    expect(log.slice(-2)).toEqual(['page: load', 'page: pageshow'])
    // Past the first window an error is the app's own to hear.
    held.view.dispatchEvent(Object.assign(new held.view.Event('unhandledrejection'), { reason: new Error('later') }))
    expect(overlayText(held)).toBeUndefined()
  })

  it.each([
    ['a runtime script that is not there', { without: ['orivon-electron/runtime.js'] }, {}, 'http://site.test/orivon-electron/runtime.js did not load'],
    ['a runtime script that leaves no runtime', { files: { 'orivon-electron/runtime.js': "log('runtime')" } }, {}, 'orivon-electron/runtime.js was evaluated and left no runtime at globalThis.__orivonElectron.runtime.'],
    ['a main that is not there', { without: ['orivon-electron/main.js'] }, {}, 'http://site.test/orivon-electron/main.js did not load'],
    ['an esm main that throws', {}, { main: { url: `data:text/javascript,${encodeURIComponent("throw new Error('esm main threw')")}`, format: 'esm' } }, 'Error: esm main threw'],
    ['a config of another schema', {}, { schema: 2 }, 'was given a config of schema 2, and reads schema 1']
  ] as const)('%s is shown, and the page stays held', async (_name, options, config, message) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { held } = await site(options)
    let ready = false
    if (!('files' in options)) {
      Object.assign(held.view, { startRuntime: () => { startSharedRuntime(FACTORIES, held.global).parts.app.app.on('ready', () => { ready = true }) } })
    }
    const booted = startBoot(held.global, { ...CONFIG, ...config } as BootConfig)
    await booted.done
    expect(overlayText(held)).toContain(message)
    expect(booted.env.page.held).toBe(true)
    expect(held.document.readyState).toBe('loading')
    expect(ready).toBe(false)
  })

  it('a step that rejects stops the boot before the runtime, and a ready listener that throws is shown with the app ready', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = await site()
    const stopped = startBoot(first.held.global, CONFIG, { identity: async () => { throw new Error('the identity could not be set') } })
    await stopped.done
    expect(overlayText(first.held)).toContain('Error: the identity could not be set')
    expect(first.held.requested).toEqual([])
    expect(first.held.global[RUNTIME_GLOBAL]).toBeUndefined()

    const main = "__orivonElectron.runtime.require('electron').app.on('ready', () => { throw new Error('a ready listener failed') })"
    const second = await site({ files: { 'orivon-electron/main.js': main } })
    await startBoot(second.held.global, CONFIG).done
    expect(overlayText(second.held)).toContain('Error: a ready listener failed')
    expect(second.runtime().parts.app.app.isReady()).toBe(true)
  })

  it('a files step that rejects stops the boot after the runtime and before main', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { held, log, runtime } = await site()
    const booted = startBoot(held.global, { ...CONFIG, files: { index: 'orivon-electron/files.json', stamp: 'a1' } }, { install: async () => { throw new Error('a file could not be written') } })
    await booted.done
    expect(overlayText(held)).toContain('Error: a file could not be written')
    expect(log).toEqual(['runtime: env=object readyState=loading'])
    expect(runtime().parts.app.app.isReady()).toBe(false)
    expect(booted.env.page.held).toBe(true)
  })
})

describe('a main that opens no window', () => {
  const quiet = "__orivonElectron.runtime.require('electron').app.whenReady().then(() => { log('main: ready, and no window') })"

  /** Keeps the ten-second timer for the test to fire, and lets every other timer run. */
  function holdTimer (held: HeldPage): Array<() => void> {
    const kept: Array<() => void> = []
    const timeout = held.view.setTimeout.bind(held.view) as (run: () => void, after?: number) => number
    Object.assign(held.view, { setTimeout: (run: () => void, after?: number) => after === NO_WINDOW_MS ? kept.push(run) : timeout(run, after) })
    return kept
  }

  it('is said in the page in one plain line ten seconds after ready, and warned of on the console; a window that loads later takes the line away', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { held, log, runtime } = await site({ files: { 'orivon-electron/main.js': quiet } })
    const timers = holdTimer(held)
    const booted = startBoot(held.global, CONFIG)
    held.parsed()
    held.loaded()
    await booted.done
    expect(timers).toHaveLength(1)
    expect(warn).not.toHaveBeenCalled()
    expect(overlayText(held)).toBeUndefined()
    timers[0]?.()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('main has loaded no window')
    // The visitor did nothing wrong, and the app may only be slow: a line as the gate's, not an error.
    expect(overlayText(held)).toBe(STILL_STARTING)
    expect(STILL_STARTING).toBe('This Web3site is still starting')
    expect(held.document.querySelector('[data-orivon-electron-overlay]')?.getAttribute('data-orivon-electron-overlay')).toBe('notice')
    expect(booted.env.page.held).toBe(true)

    await new (runtime().parts.windows.BrowserWindow)({}).loadURL('app://bundle/index.html')
    expect(log.slice(-2)).toEqual(['page: load', 'page: pageshow'])
    expect(overlayText(held)).toBeUndefined()
  })

  it('is never said while the gate holds the page, whose line is the gate\'s, and leaves an error shown before it', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const gated = await site({ grants: [] })
    const none = holdTimer(gated.held)
    await startBoot(gated.held.global, CONFIG).done
    expect(none).toEqual([])
    expect(overlayText(gated.held)).toBe(WAITING)

    const failed = await site({ files: { 'orivon-electron/main.js': "__orivonElectron.runtime.require('electron').app.on('ready', () => { throw new Error('a ready listener failed') })" } })
    const timers = holdTimer(failed.held)
    await startBoot(failed.held.global, CONFIG).done
    timers[0]?.()
    expect(overlayText(failed.held)).toContain('Error: a ready listener failed')
    expect(overlayText(failed.held)).not.toContain(STILL_STARTING)
  })

  it('is shown in the page while a developer serves it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { held } = await site({ files: { 'orivon-electron/main.js': quiet } })
    const timers = holdTimer(held)
    await startBoot(held.global, { ...CONFIG, dev: true }).done
    timers[0]?.()
    expect(overlayText(held)).toContain('main has loaded no window')
    expect(overlayText(held)).not.toContain(STILL_STARTING)
    expect(held.document.querySelector('[data-orivon-electron-overlay]')?.getAttribute('data-orivon-electron-overlay')).toBe('error')
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([[true], [false]])('says nothing once a window has loaded (dev: %s)', async (dev) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { held, log } = await site()
    const timers = holdTimer(held)
    startBoot(held.global, { ...CONFIG, dev })
    held.parsed()
    held.loaded()
    await until('the load', () => log.includes('main: loadURL resolved'))
    expect(timers).toHaveLength(1)
    timers[0]?.()
    expect(overlayText(held)).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })
})

describe("the app's packed files", () => {
  const APP = CONFIG.appPath
  const PACKED = { 'static/hello.txt': 'hello from a packed file', 'static/sound/done.wav': 'RIFF and so on', 'package.json': '{"name":"toy"}' }
  /** A main that reads one of its own files as it is evaluated, and opens no window. */
  const READS = `
    const fs = __orivonElectron.runtime.require('fs')
    log('main: hello.txt=' + fs.readFileSync('${APP}/static/hello.txt'))`

  /** A built page whose runtime carries an `fs` over `disk`, on a site that serves `packed`. */
  async function unpacking (packed: Packed, disk: MemoryFs, options: Parameters<typeof site>[0] = {}): Promise<Site & { served: ReturnType<typeof fakeSite>, config: BootConfig }> {
    const started = await site({ ...options, files: { 'orivon-electron/runtime.js': `${RUNTIME}; carryFs()`, 'orivon-electron/main.js': READS, ...options.files } })
    const served = fakeSite()
    served.serve(packed)
    Object.assign(started.held.view, {
      // The step asks for the address of a file of the site: the origin's root, then the URL the config or the index gives.
      fetch: async (url: string) => await served.fetch(new URL(url).pathname.slice(1)),
      carryFs: () => { started.runtime().define('fs', { promises: disk.promises, readFileSync: (path: string) => disk.text(path) }) }
    })
    return { ...started, served, config: { ...CONFIG, files: { index: packed.indexUrl, stamp: packed.index.stamp } } }
  }

  it('are written under the app path after the runtime and before main, under one line that counts them', async () => {
    const disk = memoryFs()
    const packed = packFiles(PACKED, 's1', 16)
    const { held, log, served, config } = await unpacking(packed, disk)
    // The first part waits, so the page can be read while the step runs.
    let arrive = (): void => {}
    const fetch = served.fetch
    const slow = async (url: string): ReturnType<typeof fetch> => {
      if (url === packed.index.parts[0]?.url) await new Promise<void>((resolve) => { arrive = resolve })
      return await fetch(url)
    }
    Object.assign(held.view, { fetch: async (url: string) => await slow(new URL(url).pathname.slice(1)) })

    const booted = startBoot(held.global, config)
    await until('the first part', () => served.requested.length === 1 && overlayText(held) !== undefined)
    expect(overlayText(held)).toBe(unpackingLine(0, 3))
    expect(held.document.querySelector('[data-orivon-electron-overlay]')?.getAttribute('data-orivon-electron-overlay')).toBe('notice')
    expect(log).toEqual(['runtime: env=object readyState=loading'])
    arrive()
    await booted.done

    expect(log).toEqual(['runtime: env=object readyState=loading', 'app: manifest fetched', 'main: hello.txt=hello from a packed file'])
    expect(disk.text(`${APP}/static/sound/done.wav`)).toBe('RIFF and so on')
    expect(JSON.parse(disk.text(installRecordPath(APP)) ?? '')).toMatchObject({ stamp: 's1' })
    expect(served.requested).toEqual([packed.indexUrl, ...packed.index.parts.map((part) => part.url)])
    // The line went with the last file: the page is held, and shows nothing of the step.
    expect(overlayText(held)).toBeUndefined()
    expect(booted.env.page.held).toBe(true)

    // The next start of the same build finds its stamp and fetches nothing.
    const again = await unpacking(packed, disk)
    await startBoot(again.held.global, again.config).done
    expect(again.served.requested).toEqual([])
    expect(again.log.at(-1)).toBe('main: hello.txt=hello from a packed file')
    expect(overlayText(again.held)).toBeUndefined()
  })

  it.each([
    ['a file that cannot be written', (disk: MemoryFs, _packed: Packed) => { disk.breakWrite(`${APP}/static/sound/done.wav`, new Error('ENOSPC: no space left on device, write')) }, "The file 'static/sound/done.wav' of this app could not be written"],
    ['a part the site does not have', (_disk: MemoryFs, packed: Packed) => { (packed.site as Map<string, Uint8Array>).delete(packed.index.parts[1]?.url ?? '') }, 'files-1.s1.bin could not be fetched: the Web3site answered 404']
  ] as const)('%s is shown over the held page by name, and main does not run', async (_name, spoil, said) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const disk = memoryFs()
    const packed = packFiles(PACKED, 's1', 16)
    spoil(disk, packed)
    const { held, log, runtime, config } = await unpacking(packed, disk)
    const booted = startBoot(held.global, config)
    await booted.done

    expect(overlayText(held)).toContain(STOPPED)
    expect(overlayText(held)).toContain(said)
    expect(held.document.querySelectorAll('[data-orivon-electron-overlay]')).toHaveLength(1)
    expect(log).toEqual(['runtime: env=object readyState=loading'])
    expect(runtime().parts.app.app.isReady()).toBe(false)
    expect(booted.env.page.held).toBe(true)
    expect(JSON.parse(disk.text(installRecordPath(APP)) ?? '')).toMatchObject({ stamp: null })
  })

  it('are not asked for in a hidden frame, nor by an app that packs none', async () => {
    const disk = memoryFs()
    const { held, log, served } = await unpacking(packFiles(PACKED, 's1'), disk, { files: { 'orivon-electron/main.js': "log('main: evaluated')" } })
    await startBoot(held.global, CONFIG).done
    expect(log.at(-1)).toBe('main: evaluated')
    expect(served.requested).toEqual([])
    expect(disk.calls).toEqual([])
  })
})

describe('the boot in a hidden frame', () => {
  it('takes orivon and process from the tab and joins its runtime, without running main', async () => {
    const tab = await site()
    const joined: FrameJoin[] = []
    const seat: RuntimeGlobal = { env: {} as BootEnv, runtime: null }
    tab.held.global[RUNTIME_GLOBAL] = { env: {} as BootEnv, runtime: { adopt: (frame: FrameJoin) => { joined.push(frame); return seat } } as unknown as RuntimeApi }

    const html = '<html><head><script type="orivon/held" data-orivon-type="classic" src="worker.js"></script></head><body></body></html>'
    const files = { 'orivon-electron/preload.js': "log('frame preload: readyState=' + document.readyState)", 'worker.js': "log('frame script: orivon=' + (typeof orivon))" }
    const frame = await openPage({ html, files, url: 'http://site.test/worker.html' })
    pages.push(frame)
    const frameView = frame.view
    Object.defineProperty(frameView, 'parent', { configurable: true, value: tab.held.global })

    const booted = startBoot(frame.global, { ...CONFIG, pages: [{ path: 'index.html', hidden: false, require: false }, { path: 'worker.html', hidden: true, require: false }] })
    // Joined before the boot returns: the frame's realm has its runtime from its first statement on.
    expect(frame.global[RUNTIME_GLOBAL]).toBe(seat)
    expect(frame.global.orivon).toBe(tab.held.global.orivon)
    expect(frame.global.process).toBe(tab.held.global.process)
    expect(joined).toHaveLength(1)
    expect(joined[0]?.global).toBe(frame.global)
    expect(joined[0]?.page).toBe(booted.env.page)
    expect(joined[0]?.page.held).toBe(true)
    expect(frame.document.readyState).toBe('loading')
    await booted.done
    expect(frame.requested).toEqual([])
    expect(tab.log).toEqual([])
    // The frame is a renderer of the app as the tab is: its own navigator names Electron once.
    expect(String(frame.global.navigator?.userAgent).match(/Electron\//g)).toHaveLength(1)

    // The tab's window model loads the frame's page through the frame's own host.
    frame.parsed()
    frame.loaded()
    joined[0]?.page.release()
    await joined[0]?.page.whenLoaded()
    expect(frame.log).toEqual(['frame preload: readyState=loading', 'frame script: orivon=object'])
  })

  it('is no frame of the app under a parent of another origin or one with no runtime', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const plain = await site({ orivon: false })
    const other = await site({ orivon: false })
    const otherView = other.held.view
    Object.defineProperty(otherView, 'parent', { configurable: true, value: plain.held.global })
    await startBoot(other.held.global, CONFIG).done
    expect(overlayText(other.held)).toBe(WAITING)

    const framed = await site({ orivon: false })
    const framedView = framed.held.view
    const foreign = new Proxy({}, { get: () => { throw new DOMException('Blocked a frame from accessing a cross-origin frame.', 'SecurityError') } })
    Object.defineProperty(framedView, 'parent', { configurable: true, value: foreign })
    await startBoot(framed.held.global, CONFIG).done
    expect(overlayText(framed.held)).toBe(WAITING)
  })
})

describe('a page whose scripts call require', () => {
  const html = '<html><head><script type="orivon/held" data-orivon-type="classic" src="classic.js"></script></head><body></body></html>'
  const files = { 'classic.js': "log('page: require is ' + (typeof require === 'function' && require === __orivonElectron.runtime.require ? 'the runtime one' : typeof require))" }

  it.each([[true, 'page: require is the runtime one'], [false, 'page: require is undefined']] as const)('has the runtime\'s require as its global one before its first script runs, where the config says so (%s)', async (wanted, line) => {
    const { held, log } = await site({ html, files })
    startBoot(held.global, { ...CONFIG, pages: [{ path: 'index.html', hidden: false, require: wanted }] })
    held.parsed()
    held.loaded()
    await until('the load', () => log.includes('main: loadURL resolved'))
    expect(log).toContain(line)
  })

  it.each([true, false])('in a hidden frame it is the require of the frame\'s own runtime, for the page the frame shows (%s)', async (wanted) => {
    const tab = await site()
    const frameRequire = (): unknown => ({})
    const seat: RuntimeGlobal = { env: {} as BootEnv, runtime: { require: frameRequire } as unknown as RuntimeApi }
    tab.held.global[RUNTIME_GLOBAL] = { env: {} as BootEnv, runtime: { adopt: () => seat } as unknown as RuntimeApi }
    const frame = await openPage({ html: '<html><head></head><body></body></html>', url: 'http://site.test/windows/worker.html' })
    pages.push(frame)
    const frameView = frame.view
    Object.defineProperty(frameView, 'parent', { configurable: true, value: tab.held.global })

    // The tab's own page says the opposite, so the answer is the frame's page's and not the first page's.
    startBoot(frame.global, { ...CONFIG, pages: [{ path: 'index.html', hidden: false, require: !wanted }, { path: 'windows/worker.html', hidden: true, require: wanted }] })
    expect(frame.global.require).toBe(wanted ? frameRequire : undefined)
  })
})

describe('the smallest whole app', () => {
  it.each(MODELS)('records the order it records in Electron, and shows what it shows there (%s)', async (_name, factories) => {
    const disk = new Map<string, string>()
    const files = {
      'orivon-electron/runtime.js': 'startRuntime()',
      'orivon-electron/main.js': asBundle(TOY_MAIN, CONFIG.mainDirname),
      'orivon-electron/preload.js': asBundle(TOY_PRELOAD, CONFIG.mainDirname),
      'classic.js': TOY_CLASSIC,
      'module.js': { after: 10, source: TOY_MODULE }
    }
    const { held } = await site({ html: TOY_PAGE, files })
    Object.assign(held.view, {
      startRuntime: () => {
        const runtime = startSharedRuntime(factories, held.global)
        // The two built-ins main requires, as the shared runtime defines the ones it carries.
        runtime.define('fs', {
          mkdirSync: () => undefined,
          writeFileSync: (file: string, text: string) => { disk.set(file, text) },
          readFileSync: (file: string) => disk.get(file)
        })
        runtime.define('path', {
          join: (...parts: string[]) => parts.join('/').replace(/\/+/g, '/'),
          dirname: (file: string) => file.slice(0, file.lastIndexOf('/'))
        })
      }
    })
    startBoot(held.global, CONFIG)
    held.parsed()
    held.loaded()

    const view = held.view as unknown as { __done?: Promise<string[]>, __order: string[] }
    await until('module.js', () => view.__done !== undefined)
    expect(await view.__done).toEqual(TOY_ORDER)
    expect(view.__order).toEqual(TOY_ORDER)

    const text = (selector: string): string | null | undefined => held.document.querySelector(selector)?.textContent
    expect(held.document.title).toBe('Toy Electron app')
    expect(text('h1')).toBe('Toy Electron app')
    expect(text('#note')).toBe('note: note kept by main')
    expect(text('#ping')).toBe('ping: 2')
    expect(text('#from-main')).toBe('from main: hello from main')
    expect(text('#order')).toBe(TOY_ORDER.join('\n'))
    expect(held.document.documentElement.dataset.preload).toBe('dom-content-loaded')
    expect(disk.get('/orivon/app/note.txt')).toBe('note kept by main')
  })
})
