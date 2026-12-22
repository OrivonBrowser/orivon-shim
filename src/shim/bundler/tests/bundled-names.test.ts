// Every function and class a shim module exports keeps Node's `.name` in a bundle built through the plugin. esbuild
// renames a top-level binding that collides with another module's (`ok` becomes `ok2`, `class Interface` becomes
// `Interface2`, a class that names itself inside its body becomes `_MIMEParams`), and a minified build renames every
// one; the unit tests run the modules unbundled and cannot see either. Each module of `module-map.ts` is bundled alone
// twice, plain and minified, with esbuild's `keepNames` off, and each bundle prints the `.name` of what the module
// exports: its functions and classes, the static and prototype methods of each, and the functions one level inside
// an exported object (`fs.promises`, `util.types`, `path.posix`). The same walk over `node:<name>` in the Node that
// runs the tests gives what each should be, for every path both sides have. A member the shim refuses by name is
// a function and is compared like any other.
//
// What is expected is Node's name where Node chose it: the member's own key, or the key of another export that is the
// same function in Node (`net.createConnection` is `connect`). Where Node's name is neither (an anonymous function
// assigned to a method gives `''`; a wrapper gives `deprecated`, `wrappedFn`, `value`), it is an accident of how Node
// builds the function and differs between Node releases, so the shim may carry it or the member's own key. A name that
// is neither is a rename. `NODE_NAME_EXCEPTIONS` holds the members whose shim name legitimately differs from all that.

import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SHIM_MODULE_MAP } from '../../module-map.js'
import type { SupportTable } from '../../support-table.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const run = promisify(execFile)
const NODE_MODULES = fileURLToPath(new URL('../../../../node_modules', import.meta.url))
const SUPPORT = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable

type Mode = 'plain' | 'minified'
const MODES: readonly Mode[] = ['plain', 'minified']

/** One function found by the walk: its `.name`, and which function it is, so two keys holding one function can be told. */
type Found = readonly [name: string, ref: number]
type Table = Record<string, Found[]>

/**
 * The walk, as source: it runs inside each bundle and, on the Node side, in a child process. Paths read `key` for an
 * export, `key.member` for a static method or a function inside an exported object, and `key#member` for a prototype
 * method. Only data properties are read below the exports: a getter below them could be anything.
 */
const WALK = String.raw`
const refs = new Map()
const refOf = (fn) => { if (!refs.has(fn)) refs.set(fn, refs.size); return refs.get(fn) }
const OWN = new Set(['length', 'name', 'prototype', 'caller', 'arguments'])
const isFn = (value) => typeof value === 'function'
const isObject = (value) => typeof value === 'object' && value !== null
const add = (table, path, fn) => { (table[path] ??= []).push([fn.name, refOf(fn)]) }
const dataFunctions = (holder, skipped) => Object.getOwnPropertyNames(holder)
  .filter((key) => !skipped.has(key))
  .map((key) => [key, Object.getOwnPropertyDescriptor(holder, key)])
  .filter(([, descriptor]) => descriptor !== undefined && isFn(descriptor.value))
const visit = (table, path, value) => {
  if (isFn(value)) {
    add(table, path, value)
    for (const [key, descriptor] of dataFunctions(value, OWN)) add(table, path + '.' + key, descriptor.value)
    const prototype = Object.getOwnPropertyDescriptor(value, 'prototype')
    if (prototype !== undefined && isObject(prototype.value)) {
      for (const [key, descriptor] of dataFunctions(prototype.value, new Set(['constructor']))) add(table, path + '#' + key, descriptor.value)
    }
  } else if (isObject(value)) {
    for (const [key, descriptor] of dataFunctions(value, new Set())) add(table, path + '.' + key, descriptor.value)
  }
}
const visitExports = (table, holder, skipDefault) => {
  for (const key of Object.getOwnPropertyNames(holder)) {
    if (skipDefault && key === 'default') continue
    let value
    try { value = holder[key] } catch { continue }
    visit(table, key, value)
  }
}
const walk = (moduleObject) => {
  const table = {}
  visitExports(table, moduleObject, true)
  // A module that is a function (assert, events) is its own default.
  const main = isFn(moduleObject) ? moduleObject : moduleObject.default
  if (isFn(main)) add(table, '(default)', main)
  if (isObject(main) || (isFn(main) && main !== moduleObject)) visitExports(table, main, false)
  return table
}
`

/** Node's side of every module, from one child process: the walk over `process.getBuiltinModule('node:<name>')`. */
async function nodeTables (specifiers: readonly string[]): Promise<Record<string, Table>> {
  const program = `${WALK}
const out = {}
for (const specifier of ${JSON.stringify(specifiers)}) out[specifier] = walk(process.getBuiltinModule('node:' + specifier))
process.stdout.write(JSON.stringify(out), () => process.exit(0))
`
  const { stdout } = await run(process.execPath, ['--no-warnings', '--input-type=commonjs', '-e', program], { maxBuffer: 1 << 26 })
  return JSON.parse(stdout) as Record<string, Table>
}

/** What a module's shim prints, as a program bundled through the plugin in `mode`, run by a fresh Node. */
async function shimTable (dir: string, specifier: string, mode: Mode): Promise<Table> {
  const file = join(dir, `${mode}-${specifier.replace(/[/@:]/g, '_')}.mjs`)
  const built = await esbuild.build({
    stdin: { contents: `${WALK}\nimport * as m from 'node:${specifier}'\nprocess.stdout.write(JSON.stringify(walk(m)))\n`, resolveDir: dir, loader: 'js' },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify: mode === 'minified',
    plugins: [orivonShimPlugin()], nodePaths: [NODE_MODULES]
  })
  writeFileSync(file, built.outputFiles[0]?.text ?? '')
  const { stdout } = await run(process.execPath, ['--no-warnings', file], { cwd: dir, maxBuffer: 1 << 26, timeout: 60_000 })
  return JSON.parse(stdout) as Table
}

/** Runs `job` for each item, at most `limit` at once. */
async function pool<T> (items: readonly T[], limit: number, job: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await job(item)
  }))
}

const tailOf = (path: string): string => path.slice(Math.max(path.lastIndexOf('.'), path.lastIndexOf('#')) + 1)
const containerOf = (path: string): string => path.slice(0, path.length - tailOf(path).length)

/**
 * The names the shim's function at `path` may have, given Node's table of the module. Node's own name, where Node chose
 * it. Where Node's name is an accident (neither the key nor an alias), Node's own and the member's key both pass: a
 * shim that copies the accident is as exact as one that names the member. Nothing is expected of the module function
 * itself when Node names it after no export.
 */
function allowedNames (node: Table, path: string): { readonly allowed: ReadonlySet<string>, readonly nodeName: string, readonly chosen: boolean } | undefined {
  const [first] = node[path] ?? []
  if (first === undefined) return undefined
  const [nodeName, ref] = first
  const siblings = new Set(Object.keys(node)
    .filter((other) => containerOf(other) === containerOf(path) && node[other]?.[0]?.[1] === ref)
    .map(tailOf))
  const chosen = siblings.has(nodeName)
  if (chosen || path === '(default)') return { allowed: new Set([nodeName]), nodeName, chosen: true }
  return { allowed: new Set([nodeName, tailOf(path)]), nodeName, chosen: false }
}

/**
 * Members whose name the shim keeps different from what `allowedNames` says, because the module legitimately differs.
 * `path` is `*` for every path of the module. `row` is the member of `support.json` whose row says so, in a note that
 * holds `mention`.
 */
interface NameException { readonly module: string, readonly path: string, readonly reason: string, readonly row: string, readonly mention: string }
const NODE_NAME_EXCEPTIONS: readonly NameException[] = []

const exceptionsUsed = new Set<NameException>()

/** The support row of `member` in `module`'s table, if there is one. */
function rowOf (module: string, member: string): SupportTable['modules'][number]['rows'][number] | undefined {
  const name = module === 'sqlite' ? 'node:sqlite' : module
  return SUPPORT.modules.find((entry) => entry.runtime === 'node' && entry.name === name)?.rows.find((row) => row.members.includes(member))
}

/** The members of one bundle that are named otherwise than Node's name or the key says, one line each. */
function differences (module: string, mode: Mode, shim: Table, node: Table): string[] {
  const lines: string[] = []
  for (const [path, entries] of Object.entries(shim)) {
    const expectation = allowedNames(node, path)
    if (expectation === undefined) continue
    for (const [name] of entries) {
      if (expectation.allowed.has(name)) continue
      const exception = NODE_NAME_EXCEPTIONS.find((entry) => entry.module === module && (entry.path === '*' || entry.path === path))
      if (exception !== undefined) { exceptionsUsed.add(exception); continue }
      const accepted = expectation.chosen ? '' : `, an accident of how Node builds it, so ${JSON.stringify(tailOf(path))} passes too`
      lines.push(`${module} ${path} [${mode}]: the shim's name is ${JSON.stringify(name)}, Node's is ${JSON.stringify(expectation.nodeName)}${accepted}`)
    }
  }
  return lines
}

/** Every module the shim maps that Node has a module of the same name for; the Electron names have none. */
const SPECIFIERS = SHIM_MODULE_MAP.map((entry) => entry.specifier)
const WITH_NODE = SPECIFIERS.filter((specifier) => process.getBuiltinModule(`node:${specifier}`) !== undefined)

/**
 * Names Node gives differently on another system than Linux, whose answers the shim gives: on such a host Node's name at
 * that path is read as Linux's. Node on Windows names `fs.promises.watch` `watch`; on Linux it is `_watch`.
 */
const LINUX_NAMES: ReadonlyArray<{ readonly module: string, readonly path: string, readonly name: string }> = [
  { module: 'fs', path: 'promises.watch', name: '_watch' },
  { module: 'fs/promises', path: 'watch', name: '_watch' }
]

/** `tables` with each of `LINUX_NAMES` read as Linux's where the host is another system. */
function asOnLinux (tables: Record<string, Table>): Record<string, Table> {
  if (process.platform === 'linux') return tables
  for (const { module, path, name } of LINUX_NAMES) {
    const entries = tables[module]?.[path]
    if (entries !== undefined) tables[module]![path] = entries.map(([, ref]): Found => [name, ref])
  }
  return tables
}

let dir: string
let node: Record<string, Table>
const shim = new Map<string, Promise<Table>>()

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-bundled-names-'))
  node = asOnLinux(await nodeTables(WITH_NODE))
  const jobs = MODES.flatMap((mode) => WITH_NODE.map((specifier) => ({ mode, specifier })))
  await pool(jobs, 4, async ({ mode, specifier }) => {
    const pending = shimTable(dir, specifier, mode)
    shim.set(`${mode} ${specifier}`, pending)
    await pending.catch(() => undefined)
  })
}, 300_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('names in a bundle built without keepNames', () => {
  it('leaves out only the modules Node has no module of the same name for, which are the Electron ones', () => {
    expect(SPECIFIERS.filter((specifier) => !WITH_NODE.includes(specifier)).filter((specifier) => !/^@?electron/.test(specifier))).toEqual([])
  })

  for (const mode of MODES) {
    describe(mode, () => {
      for (const specifier of WITH_NODE) {
        it(`keeps the names of ${specifier} as Node has them`, async () => {
          const found = await shim.get(`${mode} ${specifier}`)
          expect(found, `${specifier} bundled ${mode}`).toBeDefined()
          expect(differences(specifier, mode, found ?? {}, node[specifier] ?? {})).toEqual([])
        })
      }
    })
  }

  it('lists only exceptions a bundle still needs, each with a support row that says so', () => {
    const stale: string[] = []
    for (const entry of NODE_NAME_EXCEPTIONS) {
      if (!exceptionsUsed.has(entry)) stale.push(`${entry.module} ${entry.path} is no longer an exception`)
      const row = rowOf(entry.module, entry.row)
      if (row === undefined || !row.note.includes(entry.mention)) stale.push(`${entry.module} ${entry.path}: the support.json row of ${entry.row} does not say ${entry.mention} in its note`)
    }
    expect(stale).toEqual([])
  })
})
