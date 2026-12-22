// A bundle built with `modules: 'shared'` carries no built-in and no `electron`: each is a stub over the module the
// one runtime holds. These tests hold such a bundle to what a bundle that carries the modules reads: every name a
// module's namespace exports, through a named import, a namespace import, a default import and a `require()`. They
// build the shared-runtime script as a build does, and run each bundle against the runtime it leaves.

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildAliasEntries } from '../../module-map.js'
import { NODE_BUILTIN_EXPORTS } from '../../node-builtin-exports.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import type { ShimPluginOptions } from '../esbuild-plugin.js'
import { REPOSITORY_ROOT } from './installed-layout.js'
import { PAGE_PROCESS_LACKS, runBundles } from './run-bundles.js'
import type { Ran } from './run-bundles.js'

type Format = 'iife' | 'esm'
const ENTRY = fileURLToPath(new URL('../shared-runtime.ts', import.meta.url))
const GENERATED = fileURLToPath(new URL('../shared-names.generated.json', import.meta.url))
const SHARED: ShimPluginOptions = { modules: 'shared', role: 'main' }

/**
 * Every specifier a bundle built with shared modules asks the runtime for, as an app writes it: each row of the
 * module map but `node:sqlite`, which stays in the bundle, and `@electron/remote/main`, which is no row.
 */
const SPECIFIERS = [
  ...buildAliasEntries().map((entry) => entry.prefixOnly === true ? `node:${entry.specifier}` : entry.specifier).filter((name) => name !== 'node:sqlite'),
  '@electron/remote/main'
]

/** The names Node's module of `specifier` has, or undefined where it is no module of Node (`electron` and its aliases). */
function nodeNames (specifier: string): ReadonlySet<string> | undefined {
  const exports = NODE_BUILTIN_EXPORTS.modules[specifier.replace(/^node:/, '')]
  return exports === undefined ? undefined : new Set([...exports.functions, ...exports.data])
}

let dir = ''
let runtime = ''
beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-names-')))
  const built = await esbuild.build({ entryPoints: [ENTRY], absWorkingDir: REPOSITORY_ROOT, bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
  runtime = built.outputFiles[0]?.text ?? ''
}, 120_000)
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

/** Bundles `entry` of the fixture `files`, with the plugin given `options`, or with no argument for `undefined`: a bundle that carries the modules. */
async function bundle (name: string, files: Record<string, string>, entry: string, options: ShimPluginOptions | undefined, format: Format = 'iife'): Promise<string> {
  const root = join(dir, name)
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  const built = await esbuild.build({
    entryPoints: [join(root, entry)], absWorkingDir: root, bundle: true, platform: 'node', format, write: false, logLevel: 'silent',
    plugins: [options === undefined ? orivonShimPlugin() : orivonShimPlugin(options)]
  })
  return built.outputFiles[0]?.text ?? ''
}

/** Runs `bundles` in order in one fresh Node, after the runtime script has composed the runtime from a boot's env. */
function run (bundles: readonly (readonly [string, Format])[]): Ran {
  return runBundles(dir, [{ text: runtime, format: 'iife' }, ...bundles.map(([text, format]) => ({ text, format }))], 'env')
}

/** What `source` leaves at `globalThis.out` as a shared bundle, in each output format. */
async function sharedOut (name: string, source: string, entry = 'main.js'): Promise<unknown[]> {
  const outs: unknown[] = []
  for (const format of ['iife', 'esm'] as const) {
    const ran = run([[await bundle(`${name}-${format}`, { [entry]: source }, entry, SHARED, format), format]])
    expect(ran.status, ran.stderr).toBe(0)
    outs.push(ran.out)
  }
  return outs
}

// ---- The fault as an app met it

describe('a name the shim refuses, imported by name in a shared bundle', () => {
  it('is a function as the importing module starts, as in a bundle that carries the module', async () => {
    const source = "import { _forkChild, fork } from 'child_process'\nglobalThis.out = [typeof _forkChild, typeof fork]\n"
    for (const out of await sharedOut('refused', source)) expect(out).toEqual(['function', 'function'])
    const carried = run([[await bundle('refused-carried', { 'main.js': source }, 'main.js', undefined), 'iife']])
    expect(carried.out).toEqual(['function', 'function'])
  }, 60_000)

  it('lets a main that promisifies one at its top load, and the call rejects with the error it throws', async () => {
    const source = [
      "import { TouchBar as connect } from 'electron'",
      "import { promisify } from 'util'",
      'const connectAsync = promisify(connect)',
      'globalThis.out = { loaded: typeof connectAsync }',
      'connectAsync("https://example.org").then(() => { globalThis.out.called = "resolved" }, (error) => { globalThis.out.called = [error.name, error.api] })'
    ].join('\n')
    const carried = run([[await bundle('promisified-carried', { 'main.js': source }, 'main.js', undefined), 'iife']])
    expect(carried.out).toMatchObject({ loaded: 'function', called: ['ElectronShimError', expect.stringContaining('TouchBar')] })
    for (const out of await sharedOut('promisified', source)) expect(out).toEqual(carried.out)
  }, 60_000)

  it('throws where it is called without a channel, and is the function the module object answers', async () => {
    const source = [
      "import { TouchBar as connect, TouchBar as create } from 'electron'",
      "import * as electron from 'electron'",
      'const caught = (run) => { try { run(); return "no throw" } catch (error) { return [error.name, error.api] } }',
      'globalThis.out = { sync: caught(() => connect("https://example.org")), made: caught(() => new create()), same: connect === create && connect === electron.TouchBar }'
    ].join('\n')
    const carried = run([[await bundle('refused-called-carried', { 'main.js': source }, 'main.js', undefined), 'iife']])
    expect(carried.out).toMatchObject({ made: ['ElectronShimError', expect.stringContaining('TouchBar')], same: true })
    for (const out of await sharedOut('refused-called', source)) expect(out).toEqual(carried.out)
  }, 60_000)

  it('is read from a module of ECMAScript and of CommonJS alike, and from a file Node would load as a module', async () => {
    const files = {
      'main.mjs': "import { connect } from 'http2'\nimport http2 from 'http2'\nimport { viaRequire } from './lib/cjs.cjs'\nglobalThis.out = { named: typeof connect, whole: http2 === globalThis.__orivonElectron.runtime.require('http2'), viaRequire }\n",
      'lib/cjs.cjs': "const { connect } = require('http2')\nexports.viaRequire = typeof connect\n"
    }
    for (const format of ['iife', 'esm'] as const) {
      const ran = run([[await bundle(`module-kinds-${format}`, files, 'main.mjs', SHARED, format), format]])
      expect(ran.status, ran.stderr).toBe(0)
      expect(ran.out).toEqual({ named: 'function', whole: true, viaRequire: 'function' })
    }
  }, 60_000)
})

// ---- The names the plugin gives an import

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

describe('shared-names.generated.json', () => {
  // The `process` module of a shared bundle is the bundle's own `process`, whatever the runtime holds under that name.
  const NAMED = SPECIFIERS.filter((specifier) => specifier !== 'process')

  /**
   * A bundle that carries the modules, run where the runtime is: for each module, the names its namespace exports
   * that the object the runtime holds does not own. `none` has those the namespace exports with no value; `read` those
   * it gives a value of the kind the object answers. A name the object answers with another kind is left out: an
   * import of it reads what it read through the stub alone. The test below keeps the names Node's module has.
   */
  function answeredSource (): string {
    return [
      ...NAMED.map((specifier, at) => `import * as m${String(at)} from ${JSON.stringify(specifier)}`),
      'const held = (specifier) => globalThis.__orivonElectron.runtime.require(specifier)',
      'const answered = (namespace, module) => {',
      '  const lacked = Object.keys(namespace).filter((name) => name !== "default" && !Object.hasOwn(module, name)).sort()',
      '  return { read: lacked.filter((name) => namespace[name] !== undefined && typeof module[name] === typeof namespace[name]), none: lacked.filter((name) => namespace[name] === undefined) }',
      '}',
      `globalThis.out = { ${NAMED.map((specifier, at) => `${JSON.stringify(specifier)}: answered(m${String(at)}, held(${JSON.stringify(specifier)}))`).join(', ')} }`
    ].join('\n')
  }

  /** One kind of the names above, by module, kept to Node's own: a module with none of that kind is left out. */
  function kind (answered: Record<string, Record<'read' | 'none', string[]>>, which: 'read' | 'none'): [string, string[]][] {
    return Object.entries(answered)
      .map(([specifier, names]): [string, string[]] => [specifier, names[which].filter((name) => nodeNames(specifier)?.has(name) === true)])
      .filter(([, names]) => names.length > 0).sort(([a], [b]) => a < b ? -1 : 1)
  }

  it('lists, for each module of Node, the names of Node\'s module its namespace exports that the module object does not own: with a value the object answers, and with no value', async () => {
    const ran = run([[await bundle('answered', { 'main.js': answeredSource() }, 'main.js', undefined), 'iife']])
    expect(ran.status, ran.stderr).toBe(0)
    // A name Node's module does not have is one a file of the shim exports for another, or a list a generated file of
    // stand-ins keeps: no app imports it from Node. The runtime's `electron` owns every name its namespace exports.
    const answered = ran.out as Record<string, Record<'read' | 'none', string[]>>
    const table = (rows: [string, string[]][]): string => `{\n${rows.map(([specifier, names]) => `    ${JSON.stringify(specifier)}: ${JSON.stringify(names)}`).join(',\n')}\n  }`
    const [read, none] = [kind(answered, 'read'), kind(answered, 'none')]
    for (const [specifier, names] of [...read, ...none]) for (const name of names) expect(name, specifier).toMatch(IDENTIFIER)
    const fresh = `{\n  "read": ${table(read)},\n  "none": ${table(none)}\n}\n`
    if (process.env.ORIVON_WRITE_SHARED_NAMES === '1') writeFileSync(GENERATED, fresh)
    expect(readFileSync(GENERATED, 'utf8'), 'stale: rerun with ORIVON_WRITE_SHARED_NAMES=1').toBe(fresh)
    // Every name Node's modules have is owned by its module object or built, so none is left to read by name.
    expect(JSON.parse(fresh).read).toEqual({})
    // Every `zlib` member is Node's: the module object owns each (`constants` and `crc32` among them), so none is listed as a name to read or one with no value.
    expect(JSON.parse(fresh).read).not.toHaveProperty('zlib')
    expect(JSON.parse(fresh).none).not.toHaveProperty('zlib')
    // The same holds for `stream`: its object owns `compose`, `promises` and the rest, as Node's does.
    expect(JSON.parse(fresh).none).not.toHaveProperty('stream')
  }, 60_000)

  it('lists names to read that each refuse by name when called, as the named import of a bundle that carries the module does', async () => {
    // The plugin reads such a name off the module object once, so each must be a refusal and not a working member.
    const listed = Object.entries((JSON.parse(readFileSync(GENERATED, 'utf8')) as { read: Record<string, string[]> }).read)
    const source = [
      ...listed.map(([specifier, names], at) => `import { ${names.map((name, index) => `${name} as n${String(at)}_${String(index)}`).join(', ')} } from ${JSON.stringify(specifier)}`),
      'const caught = (run) => { try { run(); return "no throw" } catch (error) { return [error.name, error.api, error.reason] } }',
      `globalThis.out = { ${listed.map(([specifier, names], at) => `${JSON.stringify(specifier)}: [${names.map((_, index) => `caught(() => n${String(at)}_${String(index)}())`).join(', ')}]`).join(', ')} }`
    ].join('\n')
    const carried = run([[await bundle('called-carried', { 'main.js': source }, 'main.js', undefined), 'iife']])
    expect(carried.status, carried.stderr).toBe(0)
    const refusals = carried.out as Record<string, string[][]>
    for (const [specifier, names] of listed) {
      names.forEach((name, at) => { expect(refusals[specifier]?.[at]?.slice(0, 2), `${specifier} ${name}`).toEqual(['OrivonShimError', expect.stringMatching(new RegExp(`\\.${name}$`))]) })
    }
    for (const out of await sharedOut('called', source)) expect(out).toEqual(carried.out)
  }, 60_000)
})

// ---- Every name of every module

/** A bundle of this leaves, for each specifier, the names its namespace exports. */
function namesSource (): string {
  return [
    ...SPECIFIERS.map((specifier, at) => `import * as m${String(at)} from ${JSON.stringify(specifier)}`),
    `globalThis.out = { ${SPECIFIERS.map((specifier, at) => `${JSON.stringify(specifier)}: Object.keys(m${String(at)})`).join(', ')} }`
  ].join('\n')
}

/**
 * A bundle of this reads every name of `names` through the four forms an app writes, and leaves what each read:
 * the `typeof` of the named import, and for the namespace, the default import and what `require()` answers, the
 * `typeof` of the member, whether the name is `in` it and whether `Object.keys` lists it.
 */
function probeSource (names: Readonly<Record<string, readonly string[]>>): string {
  const lines = [
    'const held = (module, name) => module === null || (typeof module !== "object" && typeof module !== "function") ? null : [typeof module[name], name in module, Object.keys(module).includes(name)]',
    'const read = (names, values, star, whole, required) => ({',
    '  module: [typeof whole, typeof required, whole === required],',
    '  names: Object.fromEntries(names.map((name, at) => [name, { named: typeof values[at], star: held(star, name), default: held(whole, name), require: held(required, name) }]))',
    '})',
    'globalThis.out = {}'
  ]
  SPECIFIERS.forEach((specifier, at) => {
    const all = names[specifier] ?? []
    const own = all.filter((name) => name !== 'default')
    const from = JSON.stringify(specifier)
    const locals = own.map((_, index) => `n${String(at)}_${String(index)}`)
    if (own.length > 0) lines.unshift(`import { ${own.map((name, index) => `${IDENTIFIER.test(name) ? name : JSON.stringify(name)} as ${locals[index] ?? ''}`).join(', ')} } from ${from}`)
    lines.unshift(`import * as s${String(at)} from ${from}`)
    if (all.includes('default')) lines.unshift(`import d${String(at)} from ${from}`)
    lines.push(`globalThis.out[${from}] = read(${JSON.stringify(own)}, [${locals.join(', ')}], s${String(at)}, ${all.includes('default') ? `d${String(at)}` : 'undefined'}, require(${from}))`)
  })
  return lines.join('\n')
}

interface Read {
  readonly module: readonly unknown[]
  readonly names: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

/**
 * Why an import of `name` from `specifier` may read `undefined` in a shared bundle where a bundle that carries the
 * module reads a value: the plugin does not list the name, and the module object does not own it. Undefined for
 * every other name, which reads the same in both.
 */
function readsApart (specifier: string, name: string): string | undefined {
  // A helper another file of the shim imports (`tls.connectTls`), or a member of the `process` forwards.
  if (nodeNames(specifier)?.has(name) === false) return 'a name Node\'s module does not have'
  // An import of `process` reads the process of the bundle's role, and Node's has these only in a child with a channel to its parent.
  if (specifier === 'process' && ['send', 'disconnect', '_send', '_disconnect'].includes(name)) return 'a member of a forked child\'s process alone'
  // And a page's process has none of Node's POSIX identity members, where the module a bundle carries exports each as a function that refuses by name.
  if (specifier === 'process' && (PAGE_PROCESS_LACKS as readonly string[]).includes(name)) return 'a member a page\'s process does not have'
  return undefined
}

describe('every name a module\'s namespace exports', () => {
  it.each(['iife', 'esm'] as const)('reads in a shared bundle what it reads in a bundle that carries the module: by name, off the namespace, off the default import and off require() (%s)', async (format) => {
    const listed = run([[await bundle('names', { 'main.js': namesSource() }, 'main.js', undefined), 'iife']])
    expect(listed.status, listed.stderr).toBe(0)
    const names = listed.out as Record<string, string[]>
    expect(Object.keys(names)).toEqual(SPECIFIERS)
    // Every module has names to read, the refused ones among them.
    expect(names.child_process).toContain('_forkChild')
    expect(names.electron).toContain('BrowserWindow')
    for (const specifier of SPECIFIERS) expect(names[specifier]?.length, specifier).toBeGreaterThan(0)

    // As a page's own script: the realm's `process` (the host's, less what a page's lacks: `PAGE_PROCESS_LACKS`), which is the one a bundle that carries the module reads.
    const source = probeSource(names)
    const carried = run([[await bundle(`probe-carried-${format}`, { 'main.js': source }, 'main.js', undefined, format), format]])
    expect(carried.status, carried.stderr).toBe(0)
    const shared = run([[await bundle(`probe-shared-${format}`, { 'main.js': source }, 'main.js', { modules: 'shared', role: 'page' }, format), format]])
    expect(shared.status, shared.stderr).toBe(0)

    const differing: string[] = []
    const apart = new Set<string>()
    let read = 0
    for (const specifier of SPECIFIERS) {
      const want = (carried.out as Record<string, Read>)[specifier]
      const got = (shared.out as Record<string, Read>)[specifier]
      if (want === undefined || got === undefined) throw new Error(`${specifier} was not read`)
      if (JSON.stringify(got.module) !== JSON.stringify(want.module)) differing.push(`${specifier}: the module reads ${JSON.stringify(got.module)}, and ${JSON.stringify(want.module)} where it is carried`)
      for (const [name, wanted] of Object.entries(want.names)) {
        read++
        for (const form of ['named', 'star', 'default', 'require']) {
          // The namespace of `process` is the process itself as esbuild's interop copies it: a member the process inherits is `in` it and is no key of it.
          const seen = (value: unknown): string => JSON.stringify(specifier === 'process' && form === 'star' && Array.isArray(value) ? value.slice(0, 2) : value)
          const here = seen(got.names[name]?.[form])
          const there = seen(wanted[form])
          if (here === there) continue
          // A name read apart is `undefined` through an import and nothing else: off the module object it is what it is where the module is carried.
          const why = readsApart(specifier, name)
          const unread = seen(form === 'named' ? 'undefined' : ['undefined', false, false])
          if (why !== undefined && (form === 'named' || form === 'star') && here === unread) apart.add(`${specifier} ${name}`)
          else differing.push(`${specifier} ${name} (${form}): ${here}, and ${there} where it is carried${why === undefined ? '' : ` (${why})`}`)
        }
      }
    }
    expect(read).toBeGreaterThan(1000)
    expect(differing, `${String(differing.length)} readings of ${String(read)} names differ`).toEqual([])
    // Of the names Node's module has, these alone are read apart: the four of a forked child's process, and the members a page's process lacks.
    expect([...apart].filter((entry) => nodeNames(entry.split(' ')[0] ?? '')?.has(entry.split(' ')[1] ?? '') === true).sort())
      .toEqual(['_disconnect', '_send', 'disconnect', 'send', ...PAGE_PROCESS_LACKS].map((name) => `process ${name}`).sort())
  }, 240_000)

  it.each([[false, 'iife'], [false, 'esm'], [true, 'iife'], [true, 'esm']] as const)('reads through import() as through an import statement (lowered to require(): %s, %s)', async (lowered, format) => {
    const root = join(dir, `dynamic-${String(lowered)}-${format}`)
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'main.js'), [
      'globalThis.out = {}',
      "import('http2').then((http2) => { globalThis.out.http2 = [typeof http2.connect, typeof http2.getDefaultSettings, http2.default === require('http2'), 'connect' in http2] })",
      "import('node:events').then((events) => { globalThis.out.events = [typeof events.once, events.default === require('events')] })"
    ].join('\n'))
    const built = await esbuild.build({
      entryPoints: [join(root, 'main.js')], absWorkingDir: root, bundle: true, platform: 'node', format, write: false, logLevel: 'silent',
      ...(lowered ? { supported: { 'dynamic-import': false } } : {}), plugins: [orivonShimPlugin({ modules: 'shared', role: 'process' })]
    })
    const ran = run([[built.outputFiles[0]?.text ?? '', format]])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({ http2: ['function', 'function', true, true], events: ['function', true] })
  }, 60_000)
})

// ---- What stays as it was

describe('a module of the runtime, in a shared bundle', () => {
  it('is the very object the runtime holds for require() and for a default import, a function where the module is one', async () => {
    const source = [
      "import EventEmitter from 'events'",
      "import assert from 'node:assert'",
      "import fs from 'fs'",
      "import electron from 'electron'",
      "import remoteMain from '@electron/remote/main'",
      'const held = (name) => globalThis.__orivonElectron.runtime.require(name)',
      'globalThis.out = {',
      "  events: [typeof require('events'), require('events') === held('events'), EventEmitter === held('events'), typeof new (require('events'))().on],",
      "  assert: [typeof require('assert'), require('assert') === held('assert'), assert === held('assert')],",
      "  process: [require('process') === process, process === globalThis.__orivonElectron.runtime.process('main')],",
      "  fs: [require('fs') === held('fs'), fs === held('fs'), require('node:fs') === fs],",
      "  electron: [require('electron') === held('electron'), electron === held('electron'), require('@electron/remote') === electron, remoteMain === held('@electron/remote/main')]",
      '}'
    ].join('\n')
    for (const entry of ['main.js', 'main.mjs']) {
      for (const out of await sharedOut(`objects-${entry.replace('.', '-')}`, source, entry)) {
        expect(out, entry).toEqual({
          events: ['function', true, true, 'function'], assert: ['function', true, true], process: [true, true], fs: [true, true, true], electron: [true, true, true, true]
        })
      }
    }
  }, 120_000)

  it('is asked for at the first require() or as the importing module starts, never as the bundle loads', async () => {
    const files = {
      'main.js': "globalThis.out = { viaRequire: () => typeof require('fs').readFileSync, viaImport: () => require('./later.js').read }\n",
      'later.js': "import { connect } from 'http2'\nimport path from 'path'\nexport const read = [typeof connect, typeof path.join]\n"
    }
    const probe = (step: string): string => `globalThis.steps = [...(globalThis.steps ?? []), [${step}, [...globalThis.__orivonElectron.runtime.asked]]]\nglobalThis.out.steps = globalThis.steps\n`
    const text = await bundle('lazy', files, 'main.js', SHARED)
    const ran = run([[text, 'iife'], [probe('"loaded"'), 'iife'], [probe('globalThis.out.viaRequire()'), 'iife'], [probe('globalThis.out.viaImport()'), 'iife']])
    expect(ran.status, ran.stderr).toBe(0)
    expect((ran.out as { steps: unknown }).steps).toEqual([
      ['loaded', []],
      ['function', ['fs']],
      [['function', 'function'], ['fs', 'http2', 'path']]
    ])
  }, 60_000)

  it('carries a store through every bundle of the page with no option given, the ones that never name async_hooks too', async () => {
    const main = await bundle('carry-main', {
      'main.js': "import { AsyncLocalStorage } from 'async_hooks'\nconst storage = new AsyncLocalStorage()\nglobalThis.out = {}\nstorage.run('request 1', async () => { globalThis.out.seen = await globalThis.viaPreload(() => storage.getStore()) })\n"
    }, 'main.js', SHARED)
    const preload = await bundle('carry-preload', { 'main.js': 'globalThis.viaPreload = async (read) => { await null; const answer = await globalThis.viaPage(read); return [answer, read()] }\n' }, 'main.js', { modules: 'shared', role: 'preload' })
    const pageSource = { 'main.js': 'globalThis.viaPage = async (read) => { await null; await null; return read() }\n' }
    const page = await bundle('carry-page', pageSource, 'main.js', { modules: 'shared', role: 'page' })
    const ran = run([[page, 'iife'], [preload, 'iife'], [main, 'iife']])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({ seen: ['request 1', 'request 1'] })
    expect(await bundle('carry-off', pageSource, 'main.js', { modules: 'shared', role: 'page', asyncContext: false })).not.toContain('$oc$')
  }, 60_000)

  it('is one object for every bundle of the page: a member one bundle replaces is what the others read', async () => {
    const main = await bundle('patch-main', {
      'main.js': "const fs = require('fs')\nconst original = fs.readFile\nfs.readFile = function wrapped () { return 'wrapped' }\nfs.added = 'by main'\nglobalThis.original = original\nglobalThis.out = {}\n"
    }, 'main.js', SHARED)
    const preload = await bundle('patch-preload', {
      'main.js': [
        "import fs, { readFile } from 'fs'",
        "import * as star from 'node:fs'",
        "globalThis.out.preload = { viaRequire: require('fs').readFile(), viaDefault: fs.readFile(), viaName: readFile === globalThis.original ? 'original' : readFile(), viaNamespace: star.readFile === globalThis.original ? 'original' : star.readFile(), added: [require('fs').added, fs.added] }"
      ].join('\n')
    }, 'main.js', { modules: 'shared', role: 'preload' }, 'esm')
    const ran = run([[main, 'iife'], [preload, 'esm']])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({ preload: { viaRequire: 'wrapped', viaDefault: 'wrapped', viaName: 'wrapped', viaNamespace: 'wrapped', added: ['by main', 'by main'] } })
  }, 60_000)

  it('is its stub alone where its object owns every name, and for process, whose names are the role\'s own', async () => {
    const source = "import EventEmitter, { once } from 'events'\nimport { StringDecoder } from 'string_decoder'\nimport { argv, env } from 'process'\nimport { join } from 'path'\nglobalThis.out = [typeof EventEmitter, typeof once, typeof StringDecoder, argv.length, typeof env, typeof join]\n"
    const text = await bundle('stub-alone', { 'main.js': source }, 'main.js', SHARED)
    expect([...text.matchAll(/^ {2}\/\/ (orivon-shim-[a-z-]+:\S+)$/gm)].map((match) => match[1]).sort()).toEqual([
      // The program's name, which a single entry is given (program-identity.ts).
      'orivon-shim-entry:only',
      'orivon-shim-free:process', 'orivon-shim-no-context:orivon-shim-context', 'orivon-shim-shared:events', 'orivon-shim-shared:path', 'orivon-shim-shared:process', 'orivon-shim-shared:string_decoder'
    ])
    const ran = run([[text, 'iife']])
    expect(ran.status, ran.stderr).toBe(0)
    // Main's `argv` is its own: the program alone.
    expect(ran.out).toEqual(['function', 'function', 'function', 1, 'object', 'function'])
  }, 60_000)

  it('loads where the runtime answers no object for a module, each of its names undefined', async () => {
    const text = await bundle('no-object', { 'main.js': "import http2, { connect, getDefaultSettings } from 'http2'\nglobalThis.out = [typeof http2, typeof connect, typeof getDefaultSettings]\n" }, 'main.js', SHARED)
    const ran = runBundles(dir, [{ text: "globalThis.__orivonElectron.runtime.define('http2', undefined)", format: 'iife' }, { text, format: 'iife' }], 'empty')
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual(['undefined', 'undefined', 'undefined'])
  }, 60_000)

  it('gives a name its module exports with no value as such a name, whatever the module object answers for it', async () => {
    // `stream`'s object owns `compose` as a value and `zlib`'s `constants` is the object Node has: each is read as any member is, whichever way it is imported.
    const source = [
      "import * as stream from 'stream'",
      "import { compose, Readable } from 'stream'",
      "import * as zlib from 'node:zlib'",
      "import { constants } from 'zlib'",
      'globalThis.out = {',
      "  stream: ['compose' in stream, Object.keys(stream).includes('compose'), typeof stream.compose, typeof compose, typeof Readable.from],",
      "  zlib: ['constants' in zlib, Object.keys(zlib).includes('constants'), typeof zlib.constants, typeof constants, typeof require('zlib').constants]",
      '}'
    ].join('\n')
    const carried = run([[await bundle('valueless-carried', { 'main.js': source }, 'main.js', undefined), 'iife']])
    expect(carried.status, carried.stderr).toBe(0)
    expect(carried.out).toEqual({ stream: [true, true, 'function', 'function', 'function'], zlib: [true, true, 'object', 'object', 'object'] })
    for (const out of await sharedOut('valueless', source)) expect(out).toEqual(carried.out)
  }, 60_000)

  it('gives electron\'s own getOrivon and ElectronShimError, which work as in a bundle that carries the module', async () => {
    const source = [
      "import { getOrivon, ElectronShimError, nativeImage } from 'electron'",
      "import electron from 'electron'",
      'const thrown = (run) => { try { run() } catch (error) { return error } }',
      'const missing = thrown(() => getOrivon())',
      'globalThis.orivon = { version: 0 }',
      'globalThis.out = {',
      '  missing: [missing?.name, missing?.api, missing?.reason, missing instanceof ElectronShimError],',
      '  found: getOrivon() === globalThis.orivon,',
      '  refused: thrown(() => nativeImage.createMenuSymbol()) instanceof ElectronShimError,',
      '  whole: [electron.getOrivon === getOrivon, require("electron").ElectronShimError === ElectronShimError]',
      '}'
    ].join('\n')
    for (const out of await sharedOut('electron-own', source)) {
      expect(out).toEqual({ missing: ['ElectronShimError', 'getOrivon', 'invalid-usage', true], found: true, refused: true, whole: [true, true] })
    }
  }, 60_000)

  it('gives electron\'s names too: an export with no working part is imported by name and throws by name when called', async () => {
    const source = [
      "import { autoUpdater, BrowserWindow, getOrivon, ElectronShimError } from 'electron'",
      "import { TouchBar } from '@electron/remote'",
      "import { initialize, enable } from '@electron/remote/main'",
      'const caught = (run) => { try { run(); return "no throw" } catch (error) { return [error.name, error.api] } }',
      'globalThis.out = {',
      '  kinds: [typeof autoUpdater, typeof BrowserWindow, typeof TouchBar, typeof getOrivon, typeof ElectronShimError, typeof initialize, typeof enable],',
      '  updater: caught(() => autoUpdater.checkForUpdates()), touchBar: caught(() => new TouchBar()), remoteMain: caught(() => initialize())',
      '}'
    ].join('\n')
    const carried = run([[await bundle('electron-carried', { 'main.js': source }, 'main.js', undefined), 'iife']])
    expect(carried.status, carried.stderr).toBe(0)
    for (const out of await sharedOut('electron-names', source)) expect(out).toEqual(carried.out)
    expect((carried.out as { kinds: string[] }).kinds).toEqual(['object', 'function', 'function', 'function', 'function', 'function', 'function'])
  }, 60_000)
})
