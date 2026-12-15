// The smallest whole Electron app, started the way a build starts it. Main and the preload are bundles the plugin
// made with the modules shared, so each asks the one runtime for `electron` and the built-ins; the page is held; the
// boot runs first; and the runtime script composes the real parts (`factories.ts`). It runs twice: with the boot and
// the composition taken from source, and with the two classic scripts a build places (`electron/boot.js` and
// `electron/runtime.js` of `dist/`), built here with the options `scripts/build-dist.ts` builds them with.
// `support/held-page.ts` is the page and the browser around it, and `support/toy-app.ts` the app.

import esbuild from 'esbuild'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin, type BundleRole } from '../../shim/bundler/esbuild-plugin.js'
import { startBoot } from '../boot.js'
import type { BootConfig } from '../boot-contract.js'
import { REAL_FACTORIES } from '../factories.js'
import { startSharedRuntime, type ElectronModule } from '../runtime.js'
import { BOOT_GLOBAL, RUNTIME_GLOBAL, type BootFunction, type ProcessLike, type RuntimeApi } from '../seams.js'
import type { Orivon } from '../../contracts/capability-api.js'
import { openPage, until, type HeldPage } from './support/held-page.js'
import { TOY_CLASSIC, TOY_MAIN, TOY_MODULE, TOY_ORDER, TOY_PAGE, TOY_PRELOAD } from './support/toy-app.js'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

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

/** `fs` as far as the app's main uses it, over a table the test reads. The test DOM has no `orivon.fs` for the package's own `fs` to keep files in. */
const MEMORY_FS = `{
  mkdirSync: () => undefined,
  writeFileSync: (file, text) => { disk.set(file, text) },
  readFileSync: (file) => disk.get(file)
}`

/** `path` as far as the app's main uses it, for the composition from source, which carries no built-in. */
const SMALL_PATH = `{
  join: (...parts) => parts.join('/').replace(/\\/+/g, '/'),
  dirname: (file) => file.slice(0, file.lastIndexOf('/'))
}`

/**
 * What the test adds once the runtime is composed and before main runs: the `fs` above, `path` where the runtime
 * has none, and a note of each step main's side takes, with what the page had recorded by then.
 */
const WATCH = `
(() => {
  const runtime = globalThis.${RUNTIME_GLOBAL}.runtime
  runtime.define('fs', ${MEMORY_FS})
  try { runtime.require('path') } catch { runtime.define('path', ${SMALL_PATH}) }
  const { app } = runtime.require('electron')
  const note = (step) => { steps.push([step, (window.__order || []).slice()]) }
  app.once('ready', () => { note('app: ready') })
  app.on('browser-window-created', (event, win) => {
    note('window: created')
    for (const name of ['did-start-loading', 'dom-ready', 'did-finish-load']) win.webContents.once(name, () => { note('webContents: ' + name) })
  })
})()`

let scratch: string
let scripts: { boot: string, runtime: string, main: string, preload: string }
const pages: HeldPage[] = []

/** One of the package's classic scripts, as `scripts/build-dist.ts` builds it. */
async function classicScript (source: string): Promise<string> {
  const built = await esbuild.build({
    entryPoints: [join(ROOT, source)], absWorkingDir: ROOT, bundle: true, format: 'iife', platform: 'browser', target: 'es2023', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()]
  })
  return built.outputFiles[0]!.text
}

/** One file of the app as a build bundles it for a page with a boot: every module of the runtime is a stub that asks the runtime for it. */
async function appBundle (file: string, role: BundleRole): Promise<string> {
  const built = await esbuild.build({
    entryPoints: [join(scratch, file)], absWorkingDir: scratch, bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin({ modules: 'shared', role, dirname: 'main-folder' })]
  })
  return built.outputFiles[0]!.text
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'orivon-toy-'))
  mkdirSync(scratch, { recursive: true })
  writeFileSync(join(scratch, 'main.js'), TOY_MAIN)
  writeFileSync(join(scratch, 'preload.js'), TOY_PRELOAD)
  scripts = {
    boot: await classicScript('src/shim-electron/boot.ts'),
    runtime: await classicScript('src/shim/bundler/shared-runtime.ts'),
    main: await appBundle('main.js', 'main'),
    preload: await appBundle('preload.js', 'preload')
  }
}, 120_000)

afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })

afterEach(async () => {
  for (const opened of pages.splice(0)) await opened.close()
})

/** The slice of `orivon` a start reads: the grant the gate asks for, the manifest and the app's folder. */
function toyOrivon (): Orivon {
  const app = {
    manifest: async () => ({ orivonApiVersion: 0, id: 'com.example.toy', name: 'Toy', version: '1.0.0', entry: 'index.html', capabilities: {} }),
    grants: async () => [{ id: '0', origin: 'http://site.test', capability: 'fs', patterns: [], grantedAt: 0 }],
    requestGrant: async () => false,
    onOpenUrl: () => () => {},
    requestSchemeHandler: async () => false,
    isSchemeHandler: async () => false
  }
  const fs = { mkdir: async () => {}, readFile: async (path: string) => { throw new Error(`no file at ${path}`) } }
  return { version: 0, app, fs } as unknown as Orivon
}

/** `process` as far as a start reads it, and as far as the packages the built-ins are made of read it while they are evaluated. */
function toyProcess (): ProcessLike {
  const nextTick = (run: (...args: unknown[]) => void, ...args: unknown[]): void => { queueMicrotask(() => { run(...args) }) }
  return { version: 'v24.11.1', versions: { node: '24.11.1' }, argv: [], execPath: '/orivon/app/.orivon/toy', env: {}, platform: 'linux', nextTick } as ProcessLike
}

interface Start {
  /** What the runtime script of the page is. */
  readonly runtime: string
  /** Runs the boot in the page, as the first script of a built page does. */
  readonly boot: (held: HeldPage) => void
}

const STARTS: readonly (readonly [string, () => Start])[] = [
  ['the boot and the composition from source', () => ({
    runtime: 'startRuntime()',
    boot: (held) => {
      Object.assign(held.view, { startRuntime: () => { startSharedRuntime(REAL_FACTORIES, held.global) } })
      startBoot(held.global, CONFIG)
    }
  })],
  ['the boot and runtime scripts a build places', () => ({
    runtime: scripts.runtime,
    boot: (held) => {
      // The packages the built-ins are made of read Node's name for the global object.
      Object.assign(held.view, { global: held.view })
      held.view.eval(scripts.boot)
      ;(held.global[BOOT_GLOBAL] as BootFunction)(CONFIG)
    }
  })]
]

describe('the smallest whole app, as a build starts it', () => {
  it.each(STARTS)('records the order it records in Electron, across main, the preload and the page (%s)', async (_name, start) => {
    const { runtime, boot } = start()
    const disk = new Map<string, string>()
    const steps: [string, string[]][] = []
    const files = {
      'orivon-electron/runtime.js': `${runtime}\n;${WATCH}`,
      'orivon-electron/main.js': scripts.main,
      'orivon-electron/preload.js': scripts.preload,
      'classic.js': TOY_CLASSIC,
      'module.js': { after: 10, source: TOY_MODULE }
    }
    const held = await openPage({ html: TOY_PAGE, files })
    pages.push(held)
    held.global.orivon = toyOrivon()
    held.global.process = toyProcess()
    // The IPC bus copies each message with the page's `structuredClone`, which every browser has and the test DOM lacks.
    Object.assign(held.view, { disk, steps, structuredClone })

    boot(held)
    held.parsed()
    held.loaded()

    const view = held.view as unknown as { __done?: Promise<string[]>, __order: string[] }
    /** What the boot shows over the page when the app stops before its first window. */
    const stopped = (): string | undefined => held.document.querySelector('[data-orivon-electron-overlay]')?.textContent ?? undefined
    await until('module.js', () => view.__done !== undefined || stopped() !== undefined)
    expect(stopped()).toBeUndefined()
    expect(await view.__done).toEqual(TOY_ORDER)
    expect(view.__order).toEqual(TOY_ORDER)

    // Main's side of the same start, each step with what the page had recorded when it happened: the app is ready
    // and its window made before any script of the page; `dom-ready` follows the page's `DOMContentLoaded`, and
    // `did-finish-load` its `load` and `pageshow`.
    expect(steps).toEqual([
      ['app: ready', []],
      ['window: created', []],
      ['webContents: did-start-loading', []],
      ['webContents: dom-ready', TOY_ORDER.slice(0, 5)],
      ['webContents: did-finish-load', TOY_ORDER.slice(0, 8)]
    ])

    const text = (selector: string): string | null | undefined => held.document.querySelector(selector)?.textContent
    expect(held.document.title).toBe('Toy Electron app')
    expect(text('#note')).toBe('note: note kept by main')
    expect(text('#ping')).toBe('ping: 2')
    expect(text('#from-main')).toBe('from main: hello from main')
    expect(text('#order')).toBe(TOY_ORDER.join('\n'))
    expect(held.document.documentElement.dataset.preload).toBe('dom-content-loaded')
    expect(disk.get('/orivon/app/note.txt')).toBe('note kept by main')

    // The boot gave the app Electron's identity: main's `process` (what its bundle reads as `process`) and the page's.
    const started = held.global[RUNTIME_GLOBAL]?.runtime as RuntimeApi
    expect([started.process('main').versions.electron, started.process('main').type, held.global.process?.type]).toEqual(['44.0.0', 'browser', 'renderer'])

    // The app has no synchronous message of its own: one sent from the page is answered by main on the spot.
    const electron = started.require('electron') as ElectronModule
    electron.ipcMain.on('sum', (event: { returnValue: unknown }, a: number, b: number) => { event.returnValue = a + b })
    expect(electron.ipcRenderer.sendSync('sum', 2, 3)).toBe(5)
    // The page was given no `require`: its config does not say its scripts call it.
    expect(held.global.require).toBeUndefined()
  })
})
