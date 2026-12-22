// What a throw nobody catches does in main: its own `process` listeners hear it, and with none Electron's box shows.
// Electron's main shows none for a throw of another realm's code, or for a rejection.

import { describe, expect, it, vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../../shim/globals.js'
import { createElectronRuntime } from '../runtime.js'
import type { BootConfig, ProcessLike, RealmGlobal } from '../seams.js'
import { FAKE_FACTORIES, fakeEnv, manualTasks } from './support/seam-fakes.js'

const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'o/runtime.js',
  main: { url: 'o/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '', identify: true },
  appPath: '/orivon/app/.orivon/install/app',
  mainDirname: '/orivon/app/.orivon/install/app'
}

function app () {
  const listeners = new Map<string, Set<(event: never) => void>>()
  const target = {
    location: { origin: 'https://app.test' },
    addEventListener: (type: string, listener: (event: never) => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener) },
    removeEventListener: (type: string, listener: (event: never) => void) => { listeners.get(type)?.delete(listener) }
  }
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target as unknown as GlobalsTarget)
  const boxes = vi.fn()
  const env = fakeEnv(manualTasks(), [], { config: CONFIG, global: target as unknown as RealmGlobal })
  const runtime = createElectronRuntime(env, { ...FAKE_FACTORIES, modules: [() => ({ dialog: { showErrorBox: boxes } })] })
  const main = runtime.process('main') as ProcessLike & { on: (event: string, listener: (value: unknown) => void) => void }
  const dispatch = (type: string, fields: object): void => {
    for (const listener of listeners.get(type) ?? []) listener({ preventDefault: () => {}, ...fields } as never)
  }
  const thrown = (error: Error, file = 'https://app.test/o/main.js'): void => { dispatch('error', { error, message: `Uncaught ${error.message}`, filename: file }) }
  env.page.release()
  return { main, boxes, thrown, dispatch }
}

describe('main\'s uncaught errors', () => {
  it('reach the listeners of main\'s process, with no box', () => {
    const { main, boxes, thrown, dispatch } = app()
    const heard: unknown[] = []
    main.on('uncaughtException', (error) => heard.push(['throw', (error as Error).message]))
    main.on('unhandledRejection', (reason) => heard.push(['rejection', (reason as Error).message]))
    thrown(new RangeError('thrown'))
    dispatch('unhandledrejection', { reason: new Error('rejected'), promise: {} })
    expect(heard).toEqual([['throw', 'thrown'], ['rejection', 'rejected']])
    expect(boxes).not.toHaveBeenCalled()
  })

  it('show Electron\'s box when nothing listens, for a throw in main\'s own file only', () => {
    const { boxes, thrown } = app()
    thrown(new RangeError('of the page'), 'https://app.test/page.js')
    expect(boxes).not.toHaveBeenCalled()
    thrown(new RangeError('boom'))
    expect(boxes).toHaveBeenCalledExactlyOnceWith('A JavaScript error occurred in the main process', expect.stringMatching(/^Uncaught Exception:\nRangeError: boom/))
  })
})
