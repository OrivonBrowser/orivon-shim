// The script that writes the Electron modules of support.json and keeps the file in one layout. Its rows come
// from src/shim-electron/support-rows.ts; the tests that write give it a few rows of their own.
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildTable, electronModules, expectedText, formatTable, main, missingExports, SUPPORT_FILE } from '../build-support.ts'
import { MODULE_ABOUT, REMOTE_MAIN_MODULE, SUPPORT_ROWS } from '../../src/shim-electron/support-rows.ts'
import type { SupportRow } from '../../src/shim-electron/support-rows.ts'
import type { SupportTable } from '../../src/shim/support-table.ts'

const SCRIPT = fileURLToPath(new URL('../build-support.ts', import.meta.url))

const ROWS: readonly SupportRow[] = [
  { api: 'app.getPath', kind: 'static', behaviour: 'works', note: 'Answers a folder of the site.', report: 'a folder of the site', side: 'main' },
  { api: 'app.dock', kind: 'static', behaviour: 'inert', returns: null, events: ['ready'], note: 'There is no dock.', report: 'does nothing', side: 'main', permission: 'secrets' },
  { api: 'BrowserWindow.show', kind: 'instance', behaviour: 'throws', level: 'security', note: 'Refused.', report: 'refused', side: 'both' },
  { api: 'ipcMain', kind: 'static', behaviour: 'rejects', note: 'A call rejects.', report: 'a call rejects', side: 'main' }
]

/** A copy of the real file in a folder of its own, for a test that writes. */
function copyOfFile (): string {
  const file = join(mkdtempSync(join(tmpdir(), 'orivon-support-')), 'support.json')
  copyFileSync(SUPPORT_FILE, file)
  return file
}

describe('the Electron modules the rows give', () => {
  const modules = electronModules(ROWS)

  it('are one module per export, in the order the rows name them, and `electron` for an export itself', () => {
    expect(modules.map((module) => module.name)).toEqual(['electron.app', 'electron.BrowserWindow', 'electron'])
    expect(modules.every((module) => module.runtime === 'electron')).toBe(true)
  })

  it('hold the member, not the api, with the level the behaviour gives unless the row says one', () => {
    expect(modules[0]?.rows.map((row) => [row.members, row.level])).toEqual([[['getPath'], 'full'], [['dock'], 'different']])
    expect(modules[1]?.rows[0]).toMatchObject({ members: ['show'], level: 'security', kind: 'instance', behaviour: 'throws', absent: false })
    expect(modules[2]?.rows[0]).toMatchObject({ members: ['ipcMain'], level: 'unsupported', behaviour: 'rejects' })
  })

  it('carry the fields a row states and leave the ones it does not', () => {
    expect(modules[0]?.rows[1]).toEqual({
      level: 'different', members: ['dock'], note: 'There is no dock.', report: 'does nothing', absent: false,
      behaviour: 'inert', kind: 'static', returns: null, events: ['ready'], side: 'main', permission: 'secrets'
    })
    expect(Object.keys(modules[0]?.rows[0] ?? {})).not.toContain('returns')
  })

  it('say one line about each export, the rule for an unlisted member with the exports themselves', () => {
    expect(modules.map((module) => module.about)).toEqual([MODULE_ABOUT.app, MODULE_ABOUT.BrowserWindow, MODULE_ABOUT.electron])
    expect(electronModules([{ ...ROWS[0] as SupportRow, api: 'somethingNew.call' }])[0]?.about).toBe('Electron\'s somethingNew')
  })
})

describe('the exports the package has nothing for', () => {
  it('are the exports of Electron no row names, neither the export nor a member of it', () => {
    expect(missingExports(ROWS, ['app', 'BrowserWindow', 'ipcMain', 'net', 'View'])).toEqual(['net', 'View'])
    expect(missingExports([], ['app', 'net'])).toEqual(['app', 'net'])
  })

  it('for the rows of the package, are stand-ins and none of the specifiers that answer the module', () => {
    const missing = missingExports(SUPPORT_ROWS)
    expect(missing).toEqual(expect.arrayContaining(['systemPreferences', 'contentTracing', 'BrowserView', 'Notification']))
    expect(missing.filter((name) => ['app', 'BrowserWindow', 'session', 'Menu', 'Tray', 'net', 'nativeImage', 'WebContentsView', 'View', 'BaseWindow'].includes(name) || name.includes('/'))).toEqual([])
  })
})

describe('the table a write produces', () => {
  const current = JSON.parse(readFileSync(SUPPORT_FILE, 'utf8')) as SupportTable

  it('keeps the Node half as it is and replaces the Electron half', () => {
    const stale: SupportTable = { ...current, modules: [...current.modules, { runtime: 'electron', name: 'electron.gone', about: 'x', rows: [] }] }
    const built = buildTable(stale, ROWS)
    expect(built.modules.filter((module) => module.runtime === 'node')).toEqual(current.modules.filter((module) => module.runtime === 'node'))
    expect(built.modules.filter((module) => module.runtime === 'electron').map((module) => module.name))
      .toEqual(['electron.app', 'electron.BrowserWindow', 'electron', 'webview', '@electron/remote/main'])
    expect(built.missing.node).toEqual(current.missing.node)
    expect(built.missing.electron).toEqual(missingExports(ROWS))
    expect(built.missing.electron).not.toContain('app')
    expect(built.missing.electron).toContain('session')
  })

  it('holds @electron/remote/main under its own name after the electron modules, each of its members a row', () => {
    const built = buildTable(current, ROWS)
    const row = (member: string): object => ({
      level: 'different', members: [member], note: REMOTE_MAIN_MODULE.rows[0]?.note, report: 'does nothing: main and the page run in one realm',
      absent: false, behaviour: 'inert', kind: 'static', side: 'main'
    })
    expect(built.modules.at(-1)).toEqual({ runtime: 'electron', name: '@electron/remote/main', about: REMOTE_MAIN_MODULE.about, rows: [row('initialize'), row('enable')] })
    expect(buildTable(current, ROWS, []).modules.at(-1)?.name).toBe('electron')
    expect(built.missing.electron).toEqual(missingExports(ROWS))
  })

  it('is written the same way every time, and reads back as the same table', () => {
    const text = formatTable(buildTable(current, ROWS))
    expect(formatTable(JSON.parse(text) as SupportTable)).toBe(text)
    expect(JSON.parse(text)).toEqual(buildTable(current, ROWS))
    expect(text.endsWith('}\n')).toBe(true)
  })

  it('writes missing.node one name to a line and missing.electron packed, so two branches change it at different lines', () => {
    const table = { ...buildTable(current, ROWS), missing: { node: ['cluster', 'v8'], electron: ['ImageView', 'contentTracing'] } }
    const text = formatTable(table)
    expect(text).toContain('"node": [\n      "cluster",\n      "v8"\n    ]')
    expect(text).toContain('"electron": ["ImageView", "contentTracing"]')
    expect(JSON.parse(text)).toEqual(table)
    expect(formatTable({ ...table, missing: { node: [], electron: [] } })).toContain('"node": []')
  })
})

describe('the file in the package', () => {
  it('is what a write would leave, for the rows the package has', () => {
    expect(expectedText(SUPPORT_FILE).fresh).toBe(true)
  })

  it('is checked by `--check`, which fails for a file that is not', () => {
    const file = copyOfFile()
    expect(main(['--check'], file)).toBe(0)
    writeFileSync(file, readFileSync(file, 'utf8').replace('"electron": "44"', '"electron":   "44"'))
    expect(main(['--check'], file)).toBe(1)
    expect(main([], file)).toBe(0)
    expect(main(['--check'], file)).toBe(0)
  })

  it('goes stale when a row is added, and a write brings in the module', () => {
    const file = copyOfFile()
    expect(main(['--check'], file, ROWS)).toBe(1)
    expect(main([], file, ROWS)).toBe(0)
    expect(main(['--check'], file, ROWS)).toBe(0)
    const written = JSON.parse(readFileSync(file, 'utf8')) as SupportTable
    expect(written.modules.slice(-3).map((module) => module.name)).toEqual(['electron', 'webview', '@electron/remote/main'])
    expect(main(['--check'], file, [])).toBe(1)
  })

  it('refuses an argument it does not know', () => {
    expect(main(['--fix'], copyOfFile(), [])).toBe(2)
  })

  it('runs as a command: exit 0 when fresh, 1 when stale', () => {
    const run = (args: string[]) => spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', SCRIPT, ...args], { encoding: 'utf8' })
    expect(run(['--check']).status).toBe(0)
    expect(execFileSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', SCRIPT, '--check']).toString()).toBe('')
    const stale = run(['--nope'])
    expect(stale.status).toBe(2)
    expect(stale.stderr).toMatch(/unknown argument --nope/)
  })
})
