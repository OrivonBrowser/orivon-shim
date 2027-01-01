// Holds every row of support.json to the module it describes. The table is only worth having if it is true:
// a member filed `unsupported` must refuse by name (a call throws the package's OrivonShimError, naming it) or,
// when the row says `absent`, read `undefined`; a member filed at any other level must exist and must not be a
// refusal; every member of the generated Node export list is in exactly one row, and no row names a member the
// list lacks. The Electron rows are held to the Electron module by the same rules, and the ones the runtime has
// not reached yet sit in EXPECTED_TO_FAIL, which fails when an entry starts passing, so it can only shrink.

import { readFileSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NODE_BUILTIN_EXPORTS } from '../node-builtin-exports.js'
import type { SupportModule, SupportTable } from '../support-table.js'
import { electronProblems, loadElectron, loadSurface, memberProblems, notARefusal, type Surface } from './support/support-surface.js'

const table = JSON.parse(readFileSync(fileURLToPath(new URL('../support.json', import.meta.url)), 'utf8')) as SupportTable
const nodeModules = table.modules.filter((module) => module.runtime === 'node')
/** The modules of `electron` and its exports; `@electron/remote/main`, a module of its own, is held apart. */
const electronModules = table.modules.filter((module) => module.runtime === 'electron' && (module.name === 'electron' || module.name.startsWith('electron.')))
const REMOTE_MAIN = '@electron/remote/main'

/** The specifier of module-map.ts and of the export list: `node:sqlite` is `sqlite` there. */
const specifierOf = (name: string): string => name.replace(/^node:/, '')

/** Electron members the runtime has not built yet, as `<module>.<member>`. An entry that starts passing fails the test: delete it. */
const EXPECTED_TO_FAIL: ReadonlySet<string> = new Set<string>([])

describe('the Node modules of the table', () => {
  it('are the modules of the generated export list, each once', () => {
    const names = nodeModules.map((module) => specifierOf(module.name)).sort()
    expect(names).toEqual(Object.keys(NODE_BUILTIN_EXPORTS.modules).sort())
  })

  it('name the Node version the export list was measured against', () => {
    expect(table.node).toBe(NODE_BUILTIN_EXPORTS.nodeVersion)
  })

  it.each(nodeModules.map((module) => [module.name, module] as const))('%s: every member is in exactly one row and no row names another', (_name, module) => {
    const listed = NODE_BUILTIN_EXPORTS.modules[specifierOf(module.name)]
    const real = [...(listed?.functions ?? []), ...(listed?.data ?? [])].sort()
    const filed = module.rows.flatMap((row) => row.members)
    const twice = filed.filter((member, index) => filed.indexOf(member) !== index)
    expect({ twice, missing: real.filter((member) => !filed.includes(member)), extra: filed.filter((member) => !real.includes(member)) })
      .toEqual({ twice: [], missing: [], extra: [] })
  })

  it.each(nodeModules.map((module) => [module.name, module] as const))('%s: every row is true of the module', async (_name, module) => {
    const surface = await loadSurface(specifierOf(module.name))
    const problems = module.rows.flatMap((row) => row.members.flatMap((member) => memberProblems(surface, module.name, member, row.level, row.absent)))
    expect(problems).toEqual([])
  }, 60_000)
})

describe('a Node member a developer loses something of', () => {
  it('says what is missing and whether it can be built', () => {
    const silent = nodeModules.flatMap((module) => module.rows
      .filter((row) => (row.level === 'partial' || row.level === 'unsupported') && (row.limit === undefined || row.fix === undefined))
      .map((row) => `${module.name}.${row.members[0]}`))
    expect(silent).toEqual([])
  })
})

describe('the Node modules the package has nothing for', () => {
  it('are not also in the table, and are listed once', () => {
    const inTable = new Set(nodeModules.map((module) => module.name))
    expect(table.missing.node.filter((name) => inTable.has(name))).toEqual([])
    expect(new Set(table.missing.node).size).toBe(table.missing.node.length)
  })

  it.skipIf(process.versions.node !== NODE_BUILTIN_EXPORTS.nodeVersion)('are every builtin of that Node release the table does not hold', () => {
    const inTable = new Set(nodeModules.map((module) => module.name))
    const prefixOnly = new Set(builtinModules.filter((name) => name.startsWith('node:')))
    const held = [...prefixOnly].filter((name) => inTable.has(name))
    expect([...table.missing.node].sort()).toEqual(builtinModules.filter((name) => !inTable.has(name)).sort())
    // Of the builtins Node lists only with the prefix (`sea`, `sqlite`, `test`, `test/reporters`), the table holds any subset, `sqlite` among them.
    expect(held.filter((name) => !['node:sea', 'node:sqlite', 'node:test', 'node:test/reporters'].includes(name))).toEqual([])
    expect(held).toContain('node:sqlite')
  })
})

describe('refusal and presence as a row means them', () => {
  const named = (): never => { throw new Error('plain') }

  it('a function that returns, throws something else or reads undefined is not a refusal', () => {
    expect(notARefusal(() => 1, 'x')).toMatch(/returns instead of throwing/)
    expect(notARefusal(named, 'x')).toMatch(/not a named refusal/)
    expect(notARefusal(undefined, 'x')).toMatch(/reads undefined/)
  })

  it('a table that files a working member as unsupported, or a refusal as working, is found out', async () => {
    const surface = await loadSurface('path')
    expect(memberProblems(surface, 'path', 'join', 'unsupported', false)[0]).toMatch(/marked unsupported but a call/)
    const refusing = (): never => { throw new Error('refuses') }
    const held: Surface = { def: { gone: undefined, refuses: refusing }, ns: undefined, judgedBy: 'default' }
    expect(memberProblems(held, 'path', 'gone', 'full', false)[0]).toMatch(/reads undefined/)
    expect(memberProblems(held, 'path', 'refuses', 'full', false)[0]).toMatch(/is a refusal/)
    expect(memberProblems(surface, 'path', 'join', 'unsupported', true)[0]).toMatch(/marked absent but reads function/)
    expect(memberProblems(surface, 'path', 'join', 'full', false)).toEqual([])
  })
})

/** The sentences for every Electron member that disagrees with its row, or that is on the list and agrees. */
async function electronReport (electron: Record<string, unknown>, modules: readonly SupportModule[], expected: ReadonlySet<string>): Promise<string[]> {
  const out: string[] = []
  const seen = new Set<string>()
  for (const module of modules) {
    for (const row of module.rows) {
      for (const member of row.members) {
        const key = `${module.name}.${member}`
        seen.add(key)
        const problems = await electronProblems(electron, { module: module.name, member, kind: row.kind, behaviour: row.behaviour, level: row.level })
        if (expected.has(key)) { if (problems.length === 0) out.push(`${key} passes now: take it out of EXPECTED_TO_FAIL`) } else out.push(...problems)
      }
    }
  }
  for (const key of expected) if (!seen.has(key)) out.push(`${key} is in EXPECTED_TO_FAIL and names no row`)
  return out
}

describe('the Electron modules of the table', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('load the real module under a page that has an orivon', async () => {
    const electron = await loadElectron()
    expect(typeof electron.app).toBe('object')
    expect(typeof electron.BrowserWindow).toBe('function')
  })

  it('hold every row, but the ones the runtime has not reached', async () => {
    const electron = await loadElectron()
    expect(await electronReport(electron, electronModules, EXPECTED_TO_FAIL)).toEqual([])
  })

  it(`hold the rows of ${REMOTE_MAIN}, in the runtime a built app shares and in the module a bundler gives a site`, async () => {
    const { createRemoteMain } = await import('../../shim-electron/remote.js')
    const bundled = createRequire(import.meta.url)('../bundler/remote-main.cjs') as Record<string, unknown>
    const module = table.modules.find((each) => each.name === REMOTE_MAIN)
    expect(module?.runtime).toBe('electron')
    expect(module?.rows.flatMap((row) => row.members)).toEqual(['initialize', 'enable'])
    // Its members are read off the module itself, as those of `electron` are read off the exports.
    const asExports: SupportModule = { ...module as SupportModule, name: 'electron' }
    for (const remoteMain of [createRemoteMain() as Record<string, unknown>, bundled]) {
      expect(await electronReport(remoteMain, [asExports], new Set())).toEqual([])
    }
  })

  const row = (members: string[], behaviour: 'works' | 'throws' | 'inert' | 'different', kind: 'static' | 'instance' = 'static') =>
    ({ level: behaviour === 'works' ? 'full' : behaviour === 'throws' ? 'unsupported' : 'different', members, note: 'n', report: 'r', absent: false, behaviour, kind, side: 'main' }) as const
  const fake = {
    app: { getPath: () => '/x', quit: (): never => { throw new Error('app.quit is not built') } },
    BrowserWindow: class { show (): void {} },
    Menu: undefined
  } as unknown as Record<string, unknown>
  const module = (name: string, ...rows: ReturnType<typeof row>[]): SupportModule => ({ runtime: 'electron', name, about: 'a', rows })

  it('finds a row that is wrong, whatever the kind', async () => {
    const modules = [
      module('electron.app', row(['getPath'], 'works'), row(['missing'], 'works'), row(['getPath'], 'throws')),
      module('electron.BrowserWindow', row(['show'], 'works', 'instance'), row(['hide'], 'works', 'instance')),
      module('electron.Menu', row(['popup'], 'works', 'instance'))
    ]
    const report = await electronReport(fake, modules as unknown as SupportModule[], new Set())
    expect(report).toEqual([
      'electron.app.missing: marked works but reads undefined',
      'electron.app.getPath: marked throws but a call does not fail naming the member',
      'electron.BrowserWindow.hide: marked works but reads undefined',
      'electron.Menu.popup: the module has no export Menu'
    ])
  })

  it('accepts a refusal that names the member, as a throws row', async () => {
    expect(await electronReport(fake, [module('electron.app', row(['quit'], 'throws'))] as unknown as SupportModule[], new Set())).toEqual([])
  })

  it('takes a property an object has and that reads undefined (a dock on Linux) as there, and still finds one it lacks', async () => {
    const linux = { app: { dock: undefined } } as unknown as Record<string, unknown>
    const modules = [module('electron.app', row(['dock'], 'inert'), row(['tray'], 'inert'))] as unknown as SupportModule[]
    expect(await electronReport(linux, modules, new Set())).toEqual(['electron.app.tray: marked inert but reads undefined'])
  })

  it('takes a property that throws the error that names it until the app is ready (`app.name`) as there, and fails on any other throw', async () => {
    const notReady = Object.assign(new Error('app.getName was called before the Web3site\'s manifest arrived'), { reason: 'not-ready' })
    const waiting = { app: { get name (): never { throw notReady }, get broken (): never { throw new Error('boom') } } } as unknown as Record<string, unknown>
    expect(await electronReport(waiting, [module('electron.app', row(['name'], 'different'))] as unknown as SupportModule[], new Set())).toEqual([])
    await expect(electronReport(waiting, [module('electron.app', row(['broken'], 'different'))] as unknown as SupportModule[], new Set())).rejects.toThrow('boom')
  })

  it('lets a listed member fail, and fails when a listed member passes or names no row', async () => {
    const modules = [module('electron.app', row(['getPath'], 'works'), row(['missing'], 'works'))] as unknown as SupportModule[]
    expect(await electronReport(fake, modules, new Set(['electron.app.missing', 'electron.app.getPath', 'electron.app.gone']))).toEqual([
      'electron.app.getPath passes now: take it out of EXPECTED_TO_FAIL',
      'electron.app.gone is in EXPECTED_TO_FAIL and names no row'
    ])
  })
})
