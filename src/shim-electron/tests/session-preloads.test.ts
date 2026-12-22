// `session.registerPreloadScript` and its siblings: what the list answers and refuses, and a whole app started as a
// build starts it, whose session scripts run in the page before the window's own preload.

import esbuild from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin, type BundleRole } from '../../shim/bundler/esbuild-plugin.js'
import { startBoot } from '../boot.js'
import type { BootConfig } from '../boot-contract.js'
import { REAL_FACTORIES } from '../factories.js'
import { startSharedRuntime } from '../runtime.js'
import { createSession } from '../session.js'
import { RUNTIME_GLOBAL, type ProcessLike } from '../seams.js'
import type { Orivon } from '../../contracts/capability-api.js'
import { openPage, until, type HeldPage } from './support/held-page.js'
import { realPage } from './support/real-page.js'

const sessions = (): ReturnType<typeof createSession>['defaultSession'] => createSession({
  userAgent: () => '',
  fetchOf: () => async () => undefined,
  protocol: () => undefined,
  preload: (_api, path) => ({ url: `built${path}`, format: 'iife' })
}).defaultSession

describe('the preload scripts of a session', () => {
  it('registers, lists and unregisters as Electron does', () => {
    const session = sessions()
    const id = session.registerPreloadScript({ type: 'frame', filePath: '/app/a.js' })
    expect(typeof id).toBe('string')
    expect(session.registerPreloadScript({ type: 'frame', id: 'mine', filePath: '/app/b.js' })).toBe('mine')
    expect(session.getPreloadScripts()).toEqual([{ type: 'frame', id, filePath: '/app/a.js' }, { type: 'frame', id: 'mine', filePath: '/app/b.js' }])
    expect(() => session.registerPreloadScript({ type: 'frame', id: 'mine', filePath: '/app/c.js' })).toThrow("existing ID 'mine'")
    expect(() => session.registerPreloadScript({ type: 'frame', filePath: 'a.js' })).toThrow('absolute path')
    expect(() => session.registerPreloadScript({ type: 'other', filePath: '/a.js' })).toThrow(TypeError)
    expect(() => session.registerPreloadScript({ type: 'service-worker', filePath: '/a.js' })).toThrow(expect.objectContaining({ reason: 'desktop-shell' }))
    session.unregisterPreloadScript(id)
    expect(() => session.unregisterPreloadScript(id)).toThrow('non-existing ID')
    expect(session.getPreloadScripts()).toHaveLength(1)
  })

  it('setPreloads replaces the frame scripts and getPreloads answers their paths', () => {
    const session = sessions()
    session.registerPreloadScript({ type: 'frame', filePath: '/app/old.js' })
    session.setPreloads(['/app/a.js', '/app/b.js'])
    expect(session.getPreloads()).toEqual(['/app/a.js', '/app/b.js'])
    // Deprecated: a path that is not absolute is logged and listed, not thrown.
    const logged: unknown[] = []
    const error = console.error
    console.error = (line: unknown) => { logged.push(line) }
    try {
      session.setPreloads(['/app/c.js', 'relative.js'])
    } finally {
      console.error = error
    }
    expect(logged).toEqual(['preload script must have absolute path: relative.js'])
    expect(session.getPreloads()).toEqual(['/app/c.js', 'relative.js'])
    expect(() => session.setPreloads(undefined as never)).toThrow(TypeError)
    expect(session.getPreloads()).toEqual([])
  })

  it('refuses an argument it cannot read with gin\'s words', () => {
    const session = sessions() as any
    const refused = (from: string): TypeError => new TypeError(`Error processing argument at index 0, conversion failure from ${from}`)
    expect(() => session.registerPreloadScript()).toThrow(new TypeError('Insufficient number of arguments.'))
    expect(() => session.registerPreloadScript(undefined)).toThrow(refused('undefined'))
    expect(() => session.registerPreloadScript('/a.js')).toThrow(refused('/a.js'))
    expect(() => session.registerPreloadScript({ type: 'frame' })).toThrow(refused(''))
    expect(() => session.unregisterPreloadScript(4)).toThrow(refused(''))
    expect(() => session.unregisterPreloadScript('x')).toThrow("Cannot unregister preload script with non-existing ID 'x'")
    expect(session.registerPreloadScript({ type: 'frame', id: '', filePath: '/app/a.js' })).toBe('')
  })

  it('a page with no build refuses a registration by name', () => {
    const { electron } = realPage() as unknown as { electron: any }
    expect(() => electron.session.defaultSession.registerPreloadScript({ type: 'frame', filePath: '/a.js' }))
      .toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'session.registerPreloadScript' }))
  })
})

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const APP = '/orivon/app/.orivon/install/app'

const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: { url: 'orivon-electron/preload.js', format: 'iife' },
  preloads: { 'first.js': { url: 'orivon-electron/first.js', format: 'iife' }, 'second.js': { url: 'orivon-electron/second.js', format: 'iife' } },
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: APP,
  mainDirname: APP
}

const MAIN = `
const { app, BrowserWindow, session } = require('electron')
app.whenReady().then(() => {
  session.defaultSession.registerPreloadScript({ type: 'frame', id: 'one', filePath: '${APP}/first.js' })
  session.defaultSession.registerPreloadScript({ type: 'frame', filePath: '${APP}/second.js' })
  try { session.defaultSession.registerPreloadScript({ type: 'frame', filePath: '${APP}/not-listed.js' }) } catch (error) { window.refused = error.message }
  new BrowserWindow().loadFile('index.html')
})`
const mark = (name: string): string => `require('electron'); (window.__order ||= []).push('${name}')`

let scratch: string
const built: Record<string, string> = {}
const pages: HeldPage[] = []

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'orivon-preloads-'))
  const bundle = async (name: string, source: string, role: BundleRole): Promise<void> => {
    writeFileSync(join(scratch, `${name}.js`), source)
    const result = await esbuild.build({
      entryPoints: [join(scratch, `${name}.js`)], absWorkingDir: scratch, bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent',
      plugins: [orivonShimPlugin({ modules: 'shared', role, dirname: 'main-folder' })]
    })
    built[name] = result.outputFiles[0]!.text
  }
  await bundle('main', MAIN, 'main')
  for (const name of ['first', 'second', 'preload']) await bundle(name, mark(name), 'preload')
}, 120_000)

afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })
afterEach(async () => { for (const opened of pages.splice(0)) await opened.close() })

function orivon (): Orivon {
  const app = {
    manifest: async () => ({ orivonApiVersion: 0, id: 'com.example.toy', name: 'Toy', version: '1.0.0', entry: 'index.html', capabilities: {} }),
    grants: async () => [{ id: '0', origin: 'http://site.test', capability: 'fs', patterns: [], grantedAt: 0 }],
    requestGrant: async () => false, onOpenUrl: () => () => {}, requestSchemeHandler: async () => false, isSchemeHandler: async () => false
  }
  const fs = { mkdir: async () => {}, readFile: async (path: string) => { throw new Error(`no file at ${path}`) } }
  return { version: 0, app, fs } as unknown as Orivon
}

describe('an app whose main registers preload scripts', () => {
  it('runs them in the window\'s page, in order, before its own preload', async () => {
    const files = {
      'orivon-electron/runtime.js': `startRuntime()
;globalThis.${RUNTIME_GLOBAL}.runtime.define('path', { join: (...p) => p.join('/'), dirname: (f) => f })`,
      'orivon-electron/main.js': built.main!,
      'orivon-electron/preload.js': built.preload!,
      'orivon-electron/first.js': built.first!,
      'orivon-electron/second.js': built.second!,
      'classic.js': "(window.__order ||= []).push('page')"
    }
    const held = await openPage({ html: '<!doctype html><script type="orivon/held" data-orivon-type="classic" src="classic.js"></script>', files })
    pages.push(held)
    held.global.orivon = orivon()
    held.global.process = { version: 'v24.11.1', versions: { node: '24.11.1' }, argv: [], execPath: '/x', env: {}, platform: 'linux', nextTick: (run: () => void) => { queueMicrotask(run) } } as ProcessLike
    Object.assign(held.view, { structuredClone, startRuntime: () => { startSharedRuntime(REAL_FACTORIES, held.global) } })
    startBoot(held.global, CONFIG)
    held.parsed()
    held.loaded()
    const view = held.view as unknown as { __order?: string[], refused?: string }
    await until('the page\'s script', () => view.__order?.includes('page') === true)
    expect(view.__order).toEqual(['first', 'second', 'preload', 'page'])
    expect(view.refused).toContain('not-listed.js')
    expect(view.refused).toContain('not one of the preload scripts the build listed')
  })
})
