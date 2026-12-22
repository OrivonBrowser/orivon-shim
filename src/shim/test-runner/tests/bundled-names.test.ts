// What `node:test` and `node:test/reporters` export keep Node's `.name` in a bundle built through the plugin. esbuild
// renames a top-level binding that collides with another module's, and a minified build renames every one, so the unit
// tests (which run the modules unbundled) cannot see a name lost. Each module is bundled alone, plain and minified with
// `keepNames` off, and the bundle prints the `.name` of every function and class it reaches: the exports, the static and
// prototype methods of each, the functions inside an exported object and on its class, and the classes of the objects the
// module hands out (`mock`, `mock.timers`, a mock function's context, the reporters). The same walk over Node's module
// gives what each should be.
//
// Node's name is expected where Node chose it: the member's own key, or the key of another export that is the same
// function. Where Node's name is an accident of how it builds the function (an empty name), the shim may carry it or the key.

import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const run = promisify(execFile)
const NODE_MODULES = fileURLToPath(new URL('../../../../node_modules', import.meta.url))

type Found = readonly [name: string, ref: number]
type Table = Record<string, Found[]>

/** The walk, as source: it runs inside each bundle and, for Node, in a child process. Paths read `key`, `key.member`, `key#method` and `key:class` (the name of the class of an object). */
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
    const proto = Object.getPrototypeOf(value)
    if (proto !== null && proto !== Object.prototype && isFn(proto.constructor)) {
      add(table, path + ':class', proto.constructor)
      for (const [key, descriptor] of dataFunctions(proto, new Set(['constructor']))) add(table, path + '#' + key, descriptor.value)
    }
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
  const main = moduleObject.default
  if (isFn(main)) add(table, '(default)', main)
  if (isFn(main) || isObject(main)) visitExports(table, main, false)
  if (isFn(moduleObject.spec) && isFn(moduleObject.lcov)) {
    visit(table, 'spec()', moduleObject.spec())
    visit(table, 'lcov()', moduleObject.lcov())
  }
  const mock = moduleObject.mock ?? main?.mock
  if (mock !== undefined) {
    visit(table, 'mock.timers', mock.timers)
    visit(table, 'mock.fn().mock', mock.fn().mock)
    visit(table, 'mock.property().mock', mock.property({ a: 1 }, 'a').mock)
  }
  return table
}
`

async function nodeTable (specifier: string): Promise<Table> {
  const program = `${WALK}\nprocess.stdout.write(JSON.stringify(walk(process.getBuiltinModule('node:${specifier}'))))\nprocess.exit(0)\n`
  const { stdout } = await run(process.execPath, ['--no-warnings', '--input-type=commonjs', '-e', program], { maxBuffer: 1 << 26 })
  return JSON.parse(stdout) as Table
}

async function shimTable (dir: string, specifier: string, minified: boolean): Promise<Table> {
  const file = join(dir, `${minified ? 'minified' : 'plain'}-${specifier.replace(/\//g, '_')}.mjs`)
  const built = await esbuild.build({
    stdin: { contents: `${WALK}\nimport * as m from 'node:${specifier}'\nprocess.stdout.write(JSON.stringify(walk(m)))\n`, resolveDir: dir, loader: 'js' },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify: minified,
    plugins: [orivonShimPlugin()], nodePaths: [NODE_MODULES]
  })
  writeFileSync(file, built.outputFiles[0]?.text ?? '')
  const { stdout } = await run(process.execPath, ['--no-warnings', file], { cwd: dir, maxBuffer: 1 << 26, timeout: 60_000 })
  return JSON.parse(stdout) as Table
}

const tailOf = (path: string): string => path.slice(Math.max(path.lastIndexOf('.'), path.lastIndexOf('#'), path.lastIndexOf(':')) + 1)
const containerOf = (path: string): string => path.slice(0, path.length - tailOf(path).length)

/** The names the shim's function at `path` may have: Node's where Node chose it, else Node's or the member's key. */
function allowedNames (node: Table, path: string): { allowed: ReadonlySet<string>, nodeName: string } | undefined {
  const [first] = node[path] ?? []
  if (first === undefined) return undefined
  const [nodeName, ref] = first
  const siblings = new Set(Object.keys(node).filter((other) => containerOf(other) === containerOf(path) && node[other]?.[0]?.[1] === ref).map(tailOf))
  if (siblings.has(nodeName) || path === '(default)' || path.endsWith(':class')) return { allowed: new Set([nodeName]), nodeName }
  return { allowed: new Set([nodeName, tailOf(path)]), nodeName }
}

function differences (shim: Table, node: Table): string[] {
  const found: string[] = []
  for (const [path, entries] of Object.entries(shim)) {
    const expected = allowedNames(node, path)
    if (expected === undefined) continue
    for (const [name] of entries) {
      if (!expected.allowed.has(name)) found.push(`${path}: shim ${JSON.stringify(name)}, Node ${JSON.stringify(expected.nodeName)}`)
    }
  }
  return found
}

let dir = ''
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'orivon-test-names-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe.each(['test', 'test/reporters'])('node:%s in a bundle', (specifier) => {
  it.each([false, true])('keeps Node\'s names (minified: %s)', async (minified) => {
    const node = await nodeTable(specifier)
    const shim = await shimTable(dir, specifier, minified)
    expect(Object.keys(shim).length).toBeGreaterThan(5)
    expect(differences(shim, node)).toEqual([])
  }, 120_000)
})
