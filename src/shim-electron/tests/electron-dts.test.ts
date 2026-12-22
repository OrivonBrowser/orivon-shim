// The Electron the shim follows, read off the committed excerpt of its electron.d.ts (`scripts/data/`; `electron` is not
// a dependency here, so the excerpt is what stands for the file in every run). The runtime's `electron` module, the
// specifiers that answer it and the Electron rows of support.json are each held to the exports the excerpt names, in
// both directions: an export the data lacks that the runtime or the table has is as much a finding as one it has that
// they lack. `scripts/tests/electron-exports.test.ts` holds the JSON the runtime reads to the excerpt, and the excerpt
// to a real electron.d.ts where ORIVON_ELECTRON_DTS names one.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { EXCERPT_PATH, parseElectronExports, parseElectronModules } from '../../../scripts/electron-exports.mjs'
import { SHIM_MODULE_MAP } from '../../shim/module-map.js'
import SUPPORT from '../../shim/support.json'
import { ELECTRON_SPECIFIERS } from '../runtime.js'
import { realPage } from './support/real-page.js'

const EXCERPT = readFileSync(fileURLToPath(new URL(`../../../${EXCERPT_PATH}`, import.meta.url)), 'utf8')
const DATA = parseElectronExports(EXCERPT) as { electronVersion: string, exports: Array<{ name: string, process: string[], type: 'module' | 'class' | 'function' }> }
const NAMES = DATA.exports.map((each) => each.name)

/** The names the runtime's module has that Electron's has not: Orivon's own two, and the members of `@electron/remote`, which is this module. */
const BESIDES = ['ElectronShimError', 'getOrivon', 'remote', 'getCurrentWindow', 'getCurrentWebContents', 'getGlobal']

describe('the Electron of the excerpt of electron.d.ts', () => {
  it('names the exports of its five processes, each once', () => {
    expect(new Set(NAMES).size).toBe(NAMES.length)
    expect(NAMES.length).toBeGreaterThan(40)
    expect(NAMES).toEqual(expect.arrayContaining(['app', 'BrowserWindow', 'ipcMain', 'ipcRenderer', 'net', 'parentPort', 'utilityProcess', 'WebContentsView', 'webUtils']))
  })
})

describe('the runtime against the excerpt', () => {
  it('has each export of Electron, of the kind the file declares, and no name besides Orivon\'s two and `@electron/remote`\'s four', () => {
    const { electron } = realPage()
    expect(Object.keys(electron).sort()).toEqual([...NAMES, ...BESIDES].sort())
    // What Electron's main reads as `undefined`, as the support rows say.
    const inert = ['parentPort', 'IpcMainServiceWorker']
    for (const { name, type } of DATA.exports) {
      expect(typeof electron[name], name).toBe(inert.includes(name) ? 'undefined' : type === 'module' ? 'object' : 'function')
    }
  })

  it('answers each module the file declares with that one module, and `@electron/remote` with it too', () => {
    const { electron, runtime } = realPage()
    const declared = parseElectronModules(EXCERPT).map((each) => each.specifier)
    expect(declared).toEqual(['electron', 'electron/main', 'electron/common', 'electron/renderer', 'electron/utility'])
    for (const specifier of declared) expect(runtime.require(specifier), specifier).toBe(electron)
    expect(runtime.require('@electron/remote')).toBe(electron)
    expect(ELECTRON_SPECIFIERS).toEqual(expect.arrayContaining(declared))
  })

  it('has every declared module as a ready row of the module map, the one `electron` is', () => {
    const rows = new Map(SHIM_MODULE_MAP.map((each) => [each.specifier, each]))
    const own = rows.get('electron')
    expect(own?.status).toBe('ready')
    for (const { specifier } of parseElectronModules(EXCERPT)) {
      expect(rows.get(specifier)?.status, specifier).toBe('ready')
      expect(rows.get(specifier)?.implementation, specifier).toBe(own?.implementation)
    }
  })
})

describe('the Electron rows of support.json against the excerpt', () => {
  /** The exports the rows name: a module `electron.<export>`, or a member of `electron` itself. */
  const named = (): Set<string> => {
    const names = new Set<string>()
    for (const module of SUPPORT.modules.filter((each) => each.runtime === 'electron')) {
      if (module.name === 'electron') for (const row of module.rows) for (const member of row.members) names.add(member)
      else if (module.name.startsWith('electron.')) names.add(module.name.slice('electron.'.length))
    }
    return names
  }

  it('name an export of Electron or `remote` in every module, and the table follows the major of the excerpt', () => {
    expect([...named()].filter((name) => !NAMES.includes(name) && name !== 'remote')).toEqual([])
    expect(SUPPORT.electron).toBe(DATA.electronVersion.split('.')[0])
  })

  it('and `missing.electron` holds every export the rows leave out, and no other', () => {
    const rows = named()
    const left = NAMES.filter((name) => !rows.has(name))
    expect([...SUPPORT.missing.electron as readonly string[]].sort()).toEqual(left.sort())
  })

  it('together name each of the exports once or leave it out: the table holds every export of Electron', () => {
    const rows = named()
    const missing = new Set<string>(SUPPORT.missing.electron as readonly string[])
    expect(NAMES.filter((name) => !rows.has(name) && !missing.has(name))).toEqual([])
    expect(NAMES.filter((name) => rows.has(name) && missing.has(name))).toEqual([])
    expect(NAMES.filter((name) => rows.has(name)).length + missing.size).toBe(NAMES.length)
  })
})
