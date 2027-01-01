// Writes the Electron modules of src/shim/support.json from src/shim-electron/support-rows.ts, and keeps the file in
// one canonical layout: the `electron.*` modules from `SUPPORT_ROWS`, then `webview` (the `<webview>` element) from
// `WEBVIEW_MODULE` and `@electron/remote/main` from `REMOTE_MAIN_MODULE`, under their own names. The Node half of the file is written by hand and held to the real modules
// by src/shim/tests/support-table.test.ts; this script never changes it.
//
//   node scripts/build-support.ts            write the file
//   node scripts/build-support.ts --check    exit 1 when the file is not what a write would produce
//
// `missing.node` is written one name per line, so a change to it by two branches meets a conflict only where they touch
// the same name.
//
// `missing.electron` is the list of Electron exports the package has nothing for: the names of
// src/shim-electron/generated/electron-exports.json that no row names, neither the export nor a member of it.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { MODULE_ABOUT, REMOTE_MAIN_MODULE, SUPPORT_ROWS, WEBVIEW_MODULE, levelOf, type ModuleRows, type SupportRow } from '../src/shim-electron/support-rows.ts'
import type { SupportModule, SupportTable, SupportTableRow } from '../src/shim/support-table.ts'

export const SUPPORT_FILE = fileURLToPath(new URL('../src/shim/support.json', import.meta.url))
const EXPORTS_FILE = fileURLToPath(new URL('../src/shim-electron/generated/electron-exports.json', import.meta.url))

/** Every export name of Electron, in the order the generated list has them. */
function electronExports (): string[] {
  const { exports } = JSON.parse(readFileSync(EXPORTS_FILE, 'utf8')) as { exports: Array<{ name: string }> }
  return exports.map((each) => each.name)
}

/** The exports no row names: each can be imported, and throws by name when it is used. */
export function missingExports (rows: readonly SupportRow[], exports: readonly string[] = electronExports()): string[] {
  const named = new Set(rows.map((row) => row.api.split('.')[0]))
  return exports.filter((name) => !named.has(name))
}

/** The module of `support.json` a row belongs to, and the member's name there. */
function placeOf (api: string): { module: string, member: string } {
  const dot = api.indexOf('.')
  if (dot === -1) return { module: 'electron', member: api }
  return { module: `electron.${api.slice(0, dot)}`, member: api.slice(dot + 1) }
}

function tableRow (row: SupportRow, member: string): SupportTableRow {
  return {
    level: levelOf(row),
    members: [member],
    note: row.note,
    report: row.report,
    ...(row.limit !== undefined && { limit: row.limit }),
    ...(row.fix !== undefined && { fix: row.fix }),
    absent: false,
    behaviour: row.behaviour,
    kind: row.kind,
    ...(row.returns !== undefined && { returns: row.returns }),
    ...(row.events !== undefined && { events: row.events }),
    side: row.side,
    ...(row.permission !== undefined && { permission: row.permission })
  }
}

/** The `electron.*` modules the rows describe, in the order the rows first name them. */
export function electronModules (rows: readonly SupportRow[]): SupportModule[] {
  const modules = new Map<string, SupportTableRow[]>()
  for (const row of rows) {
    const { module, member } = placeOf(row.api)
    const list = modules.get(module) ?? []
    list.push(tableRow(row, member))
    modules.set(module, list)
  }
  return [...modules].map(([name, tableRows]) => {
    const owner = name === 'electron' ? name : name.slice('electron.'.length)
    return { runtime: 'electron', name, about: MODULE_ABOUT[owner] ?? `Electron's ${owner}`, rows: tableRows }
  })
}

/** A module of a specifier of its own, its rows as they are: each row's `api` is a member of it. */
function ownModule ({ name, about, rows }: ModuleRows): SupportModule {
  return { runtime: 'electron', name, about, rows: rows.map((row) => tableRow(row, row.api)) }
}

/** The modules under a name of their own, the `<webview>` element among them, that a write puts after the `electron.*` ones. */
const OWN_MODULES: readonly ModuleRows[] = [WEBVIEW_MODULE, REMOTE_MAIN_MODULE]

/**
 * The table a write produces: the file's Node modules, then the Electron modules the rows give and the modules of
 * `own`, and the exports the rows leave out.
 */
export function buildTable (current: SupportTable, rows: readonly SupportRow[], own: readonly ModuleRows[] = OWN_MODULES): SupportTable {
  return {
    schema: 1,
    node: current.node,
    electron: current.electron,
    modules: [...current.modules.filter((module) => module.runtime === 'node'), ...electronModules(rows), ...own.map(ownModule)],
    missing: { node: current.missing.node, electron: missingExports(rows) }
  }
}

const WIDTH = 110
/** The lists of names that are written one to a line, by their path in the file. */
const ONE_PER_LINE: ReadonlySet<string> = new Set(['missing.node'])
const isPlain = (value: unknown): boolean => value === null || typeof value !== 'object'

/** Lists of names are packed onto lines (those in `ONE_PER_LINE` take one line each), everything else is one entry per line. */
function render (value: unknown, indent: string, path = ''): string {
  if (isPlain(value)) return JSON.stringify(value)
  const inner = `${indent}  `
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    if (value.every(isPlain)) {
      const items = value.map((item) => JSON.stringify(item))
      if (ONE_PER_LINE.has(path)) return `[\n${items.map((text) => inner + text).join(',\n')}\n${indent}]`
      const flat = `[${items.join(', ')}]`
      if (indent.length + flat.length <= WIDTH - 20) return flat
      const lines: string[] = []
      let line = ''
      for (const item of items) {
        if (line !== '' && inner.length + line.length + item.length + 3 > WIDTH) { lines.push(`${line},`); line = item } else line = line === '' ? item : `${line}, ${item}`
      }
      lines.push(line)
      return `[\n${lines.map((text) => inner + text).join('\n')}\n${indent}]`
    }
    return `[\n${value.map((item) => inner + render(item, inner, path)).join(',\n')}\n${indent}]`
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined)
  if (entries.length === 0) return '{}'
  return `{\n${entries.map(([key, item]) => `${inner}${JSON.stringify(key)}: ${render(item, inner, path === '' ? key : `${path}.${key}`)}`).join(',\n')}\n${indent}}`
}

/** The text of the file for a table. */
export function formatTable (table: SupportTable): string {
  return `${render(table, '')}\n`
}

/** The text a write would leave in `file`, and whether the file holds it already. */
export function expectedText (file: string, rows: readonly SupportRow[] = SUPPORT_ROWS): { text: string, fresh: boolean } {
  const current = readFileSync(file, 'utf8')
  const text = formatTable(buildTable(JSON.parse(current) as SupportTable, rows))
  return { text, fresh: text === current }
}

export function main (args: readonly string[], file: string = SUPPORT_FILE, rows: readonly SupportRow[] = SUPPORT_ROWS): number {
  const unknown = args.filter((arg) => arg !== '--check')
  if (unknown.length > 0) {
    process.stderr.write(`build-support: unknown argument ${unknown[0] ?? ''}\n`)
    return 2
  }
  const { text, fresh } = expectedText(file, rows)
  if (args.includes('--check')) {
    if (fresh) return 0
    process.stderr.write('build-support: src/shim/support.json is stale: run `node scripts/build-support.ts`\n')
    return 1
  }
  if (!fresh) writeFileSync(file, text)
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2))
