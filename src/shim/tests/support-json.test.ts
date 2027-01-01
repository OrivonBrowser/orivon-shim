import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { nodeVersion } from '../node-builtin-exports.generated.json'
import type { SupportRow } from '../../shim-electron/support-rows.js'
import type { SupportLevel, SupportTable, SupportTableRow } from '../support-table.js'

const FILE = fileURLToPath(new URL('../support.json', import.meta.url))
const table = JSON.parse(readFileSync(FILE, 'utf8')) as SupportTable

const LEVELS: readonly SupportLevel[] = ['full', 'partial', 'different', 'security', 'unsupported']
const BEHAVIOURS = ['works', 'partial', 'different', 'inert', 'rejects', 'throws']
const ROW_KEYS = ['level', 'members', 'note', 'report', 'limit', 'fix', 'absent', 'behaviour', 'kind', 'returns', 'events', 'side', 'permission']

const isText = (value: unknown): boolean => typeof value === 'string' && value !== ''
const isAscii = (value: unknown): boolean => typeof value === 'string' && /^[\x20-\x7e]*$/.test(value)
/** The short line a build prints beside a use: lower case at the start, no full stop, 60 characters at most. */
const isReportLine = (value: string): boolean => value.length <= 60 && !/^[A-Z]/.test(value) && !value.endsWith('.')
const isNames = (value: unknown): boolean => Array.isArray(value) && value.every(isText)

/** What is wrong with a row, as sentences; empty for a row the type describes. */
function rowProblems (where: string, runtime: string, row: SupportTableRow): string[] {
  const problems: string[] = []
  const wrong = (what: string): void => { problems.push(`${where}: ${what}`) }
  for (const key of Object.keys(row)) if (!ROW_KEYS.includes(key)) wrong(`unknown key ${key}`)
  if (!LEVELS.includes(row.level)) wrong(`level ${String(row.level)}`)
  if (!isNames(row.members) || row.members.length === 0) wrong('members')
  // A `full` row has nothing to say beside a use, and a note only where the docs table needs one.
  const silent = row.level === 'full'
  if (!(silent ? typeof row.note === 'string' : isText(row.note)) || !isAscii(row.note)) wrong('note')
  if (!(silent ? typeof row.report === 'string' : isText(row.report)) || !isAscii(row.report)) wrong('report')
  else if (row.report !== '' && !isReportLine(row.report)) wrong('report line')
  if (row.limit !== undefined && !(isText(row.limit) && isAscii(row.limit) && row.limit.endsWith('.'))) wrong('limit is one ASCII sentence')
  if (row.fix !== undefined && !['can', 'core', 'browser', 'rule', 'unknown'].includes(row.fix)) wrong(`fix ${String(row.fix)}`)
  if ((row.limit === undefined) !== (row.fix === undefined)) wrong('limit and fix are stated together')
  if (row.limit !== undefined && (row.level === 'full' || row.level === 'different')) wrong(`limit on a ${row.level} row`)
  if (typeof row.absent !== 'boolean') wrong('absent')
  else if (row.absent && row.level !== 'unsupported') wrong('absent on a row that is not unsupported')
  if (runtime === 'node') {
    for (const key of ['behaviour', 'kind', 'returns', 'events', 'side', 'permission']) if (key in row) wrong(`${key} on a node row`)
    return problems
  }
  if (row.behaviour !== undefined && !BEHAVIOURS.includes(row.behaviour)) wrong(`behaviour ${String(row.behaviour)}`)
  if (row.kind !== undefined && row.kind !== 'static' && row.kind !== 'instance') wrong(`kind ${String(row.kind)}`)
  if (row.events !== undefined && !isNames(row.events)) wrong('events')
  if (row.side !== undefined && !['main', 'renderer', 'both'].includes(row.side)) wrong(`side ${String(row.side)}`)
  if (row.permission !== undefined && !isText(row.permission)) wrong('permission')
  return problems
}

function tableProblems (value: SupportTable): string[] {
  const problems: string[] = []
  if (value.schema !== 1) problems.push(`schema ${String(value.schema)}`)
  if (!isText(value.node) || !isText(value.electron)) problems.push('node and electron are version strings')
  if (!isNames(value.missing?.node) || !isNames(value.missing?.electron)) problems.push('missing.node and missing.electron are lists of names')
  const seen = new Set<string>()
  for (const module of Array.isArray(value.modules) ? value.modules : []) {
    const where = `${module.runtime} ${module.name}`
    if (module.runtime !== 'node' && module.runtime !== 'electron') problems.push(`${where}: runtime`)
    if (!isText(module.name) || !isText(module.about) || !isAscii(module.about)) problems.push(`${where}: name and about`)
    if (module.runtime === 'electron' && module.name !== 'electron' && !module.name.startsWith('electron.') && module.name !== '@electron/remote/main' && module.name !== 'webview') {
      problems.push(`${where}: an electron module is electron, electron.<export>, webview or @electron/remote/main`)
    }
    if (seen.has(where)) problems.push(`${where}: listed twice`)
    seen.add(where)
    const members = new Set<string>()
    for (const row of Array.isArray(module.rows) ? module.rows : []) {
      problems.push(...rowProblems(where, module.runtime, row))
      for (const member of Array.isArray(row.members) ? row.members : []) {
        if (members.has(member)) problems.push(`${where}: ${member} is in two rows`)
        members.add(member)
      }
    }
  }
  if (!Array.isArray(value.modules)) problems.push('modules is a list')
  return problems
}

describe('support.json', () => {
  it('is the table support-table.ts describes', () => {
    expect(tableProblems(table)).toEqual([])
  })

  it('names the Node version the export tables were measured against', () => {
    expect(table.node).toBe(nodeVersion)
  })

  it('is served as orivon-shim/support.json', () => {
    expect(createRequire(import.meta.url).resolve('orivon-shim/support.json')).toBe(FILE)
  })

  it('the check itself tells a wrong table from a right one', () => {
    const right: SupportTable = {
      schema: 1,
      node: '24.11.1',
      electron: '44',
      modules: [
        { runtime: 'node', name: 'fs', about: 'Files in the site\'s private folder', rows: [{ level: 'partial', members: ['readFileSync'], note: 'A read over 2 MiB is refused.', report: 'a read over 2 MiB is refused', absent: false }, { level: 'full', members: ['close'], note: '', report: '', absent: false }] },
        { runtime: 'electron', name: 'electron.app', about: 'The app', rows: [{ level: 'different', members: ['dock'], note: 'There is no dock.', report: 'does nothing', absent: false, behaviour: 'inert', kind: 'static', returns: null, events: ['ready'], side: 'main', permission: 'secrets' }] }
      ],
      missing: { node: ['cluster'], electron: [] }
    }
    expect(tableProblems(right)).toEqual([])
    // The remote module's main side is a module of its own, named as code imports it.
    const remoteMain = { ...right.modules[1]!, name: '@electron/remote/main', rows: [{ ...right.modules[1]!.rows[0]!, members: ['initialize'] }] }
    expect(tableProblems({ ...right, modules: [...right.modules, remoteMain] })).toEqual([])
    const wrong = JSON.parse(JSON.stringify(right)) as { modules: Array<{ name: string, rows: Array<Record<string, unknown>> }> }
    wrong.modules[0]!.rows[0]!.behaviour = 'inert'
    wrong.modules[0]!.rows.push({ level: 'nearly', members: ['readFileSync'], note: '', report: 'x', absent: false })
    wrong.modules[0]!.rows.push({ level: 'partial', members: ['statSync'], note: 'Fixed values.', report: 'Fixed values.', absent: true })
    wrong.modules[0]!.rows.push({ level: 'full', members: ['open'], note: '', report: 'a full row with a line.', absent: false })
    wrong.modules[1]!.name = 'app'
    expect(tableProblems(wrong as unknown as SupportTable)).toEqual([
      'node fs: behaviour on a node row',
      'node fs: level nearly',
      'node fs: note',
      'node fs: readFileSync is in two rows',
      'node fs: report line',
      'node fs: absent on a row that is not unsupported',
      'node fs: report line',
      'electron app: an electron module is electron, electron.<export>, webview or @electron/remote/main'
    ])
  })
})

describe('the rows of util', () => {
  const util = table.modules.find((module) => module.runtime === 'node' && module.name === 'util')
  const rowOf = (name: string): SupportTableRow | undefined => util?.rows.find((r) => r.members.includes(name))

  it('names what util.inspect prints differently in the real engine, and not the page\'s URL as a plain object', () => {
    const row = rowOf('inspect')
    expect(row?.level).toBe('different')
    for (const named of ['Promise', 'Proxy of a Map, a Set or a Date', '`[Function: A]`', 'whose `get` trap throws', '<items unknown>', 'Blob', 'AbortSignal', 'CryptoKey', '`Event { isTrusted: [Getter] }`', 'DOMException', '[Symbol(context)]']) {
      expect(row?.note, named).toContain(named)
    }
    expect(row?.note).not.toContain('plain objects')
    expect(row?.report).toBe('a Promise, Proxy, iterator or platform class differs')
  })
})

describe('the row of util.isDeepStrictEqual', () => {
  const row = table.modules.find((module) => module.runtime === 'node' && module.name === 'util')?.rows.find((r) => r.members.includes('isDeepStrictEqual'))

  it('stays different, and names the platform objects whose state the engine keeps', () => {
    expect(row?.level).toBe('different')
    for (const named of ['`CryptoKey`', '`Event`', '`AbortSignal`', 'own symbol properties', 'typed array']) expect(row?.note, named).toContain(named)
    expect(row?.report).toBe('two different Events compare equal')
  })
})

describe('the row of crypto.KeyObject', () => {
  const row = table.modules.find((module) => module.runtime === 'node' && module.name === 'crypto')?.rows.find((r) => r.members.includes('KeyObject'))

  it('stays at the security level and says where a KeyObject arrives as a key and where it does not', () => {
    expect(row?.level).toBe('security')
    expect(row?.note).toContain('A `KeyObject` sent to a thread, in `workerData` or a message of this package\'s `worker_threads`, arrives as a working key, as in Node')
    expect(row?.note).toContain('The platform\'s `structuredClone`, a bare `postMessage` and a `BroadcastChannel` give an empty object')
  })
})

describe('the row of child_process.fork', () => {
  const row = table.modules.find((module) => module.runtime === 'node' && module.name === 'child_process')?.rows.find((r) => r.members.includes('fork'))

  it('is different: the module runs as in Node, in a Web Worker', () => {
    expect(row?.level).toBe('different')
  })

  it('says which modules the plugin bundles, and what a path made at run time needs', () => {
    expect(row?.note).toContain('The plugin bundles a module whose path the build can read, under `orivon-child/`, and the site lists it in its manifest\'s assets')
    expect(row?.note).toContain('A path made only as the program runs is named in the plugin\'s `forks` option')
    expect(row?.note).toContain('`forks: false` leaves the bundling to a tool that already does it')
  })

  it('reports what is different, not what the plugin already does', () => {
    expect(row?.report).toMatch(/Web Worker/)
    expect(row?.report).not.toMatch(/bundled|listed|manifest/)
  })
})

describe('a row of src/shim-electron/support-rows.ts', () => {
  it('holds every Electron field of a table row under the same name and type', () => {
    // Checked by the compiler: the script that writes the `electron.*` modules copies these fields as they are.
    type Shared = 'behaviour' | 'kind' | 'returns' | 'events' | 'side' | 'permission' | 'note' | 'report'
    const fromRow = (row: SupportRow): Pick<SupportTableRow, Shared> => row
    const level = (row: SupportRow): SupportTableRow['level'] | undefined => row.level
    const row: SupportRow = { api: 'app.dock', kind: 'static', behaviour: 'inert', note: 'There is no dock.', report: 'does nothing', side: 'main' }
    expect(fromRow(row)).toBe(row)
    expect(level(row)).toBeUndefined()
  })
})
