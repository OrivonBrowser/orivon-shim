// An installed package is compiled as a checkout is. esbuild reads a tsconfig.json for no file below node_modules, so
// the shim's TypeScript, which this repository compiles with `strict` (the "use strict" directive), a 2023 target
// (define semantics for class fields) and `verbatimModuleSyntax`, would lose all three once npm puts it in a port's
// node_modules. The plugin compiles the package's own files with those options (`shimTsconfigRaw`), and these tests
// bundle the same modules from the checkout and from an installed layout and hold the two outputs alike.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installShim, REPOSITORY_ROOT } from './installed-layout.js'

const ESBUILD = fileURLToPath(import.meta.resolve('esbuild'))
const CHECKOUT_PLUGIN = join(REPOSITORY_ROOT, 'src', 'shim', 'bundler', 'index.js')
/** Modules that esbuild wraps (a `require()` of a module, or an `import` from a CommonJS one), where a directive is written; the checkout leaves some of them without one. */
const MODULES = [
  "import * as buffer from 'buffer'",
  "import * as util from 'util'",
  "import * as querystring from 'querystring'",
  "import * as fs from 'node:fs'",
  "import * as electron from 'electron'",
  "const assert = require('assert')",
  "const vm = require('vm')",
  "const stringDecoder = require('string_decoder')",
  'globalThis.probe = [buffer, util, querystring, fs, electron, assert, vm, stringDecoder]'
].join('\n')

type Format = 'iife' | 'cjs' | 'esm'
interface Probe { entry: string, format: Format, target: string, sourcemap?: boolean, tsconfigRaw?: object, port?: { filter: string, append: string, first: boolean } }

let dir = ''
let consumer = ''
let shim = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-compile-'))
  consumer = join(dir, 'consumer')
  shim = installShim(consumer, dirname(dirname(ESBUILD)))
  mkdirSync(join(dir, 'checkout'))
  writeFileSync(join(dir, 'probe.mjs'), `
    import { readFileSync } from 'node:fs'
    const { entry, format, target, sourcemap, tsconfigRaw, port, esbuild, plugin, cwd } = JSON.parse(process.argv[2])
    const { build } = await import(esbuild)
    const { orivonShimPlugin } = await import(plugin)
    // No legal comments: esbuild lays them out by where a file lives (listed by package below node_modules), so the layouts differ there
    // whatever the compile does. The notice the plugin adds is the subject of license-notice.test.ts.
    // A port's own load, which reads the file as TypeScript and marks what it loaded.
    const mine = port === undefined ? [] : [{ name: 'port', setup (b) { b.onLoad({ filter: new RegExp(port.filter), namespace: 'file' }, (args) => ({ contents: readFileSync(args.path, 'utf8') + port.append, loader: 'ts' })) } }]
    try {
      const built = await build({ entryPoints: [entry], absWorkingDir: cwd, outfile: entry.replace(/\\.js$/, '.out.js'), bundle: true, platform: 'node', format, target, sourcemap, tsconfigRaw, write: false, logLevel: 'silent', legalComments: 'none', plugins: port?.first === false ? [orivonShimPlugin(), ...mine] : [...mine, orivonShimPlugin()] })
      const text = (suffix) => built.outputFiles.find((file) => file.path.endsWith(suffix))?.text
      process.stdout.write(JSON.stringify({ text: text('.out.js'), map: text('.map') }))
    } catch (failure) {
      process.stdout.write(JSON.stringify({ errors: failure.errors.map((error) => error.text + ' @ ' + error.location?.file) }))
    }
  `)
})
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

/** Bundles `source` as the entry of the checkout or of the installed layout, and answers the bundle as text with its paths made layout-neutral. */
function compile (layout: 'checkout' | 'installed', source: string, format: Format, target: string, extra: Partial<Probe> = {}): { text: string, map?: string, errors?: string[] } {
  const root = layout === 'checkout' ? REPOSITORY_ROOT : consumer
  const entry = join(layout === 'checkout' ? join(dir, 'checkout') : consumer, `compile-entry-${format}.js`)
  writeFileSync(entry, source)
  const probe: Probe & { esbuild: string, plugin: string, cwd: string } = {
    entry, format, target, ...extra,
    esbuild: pathToFileURL(ESBUILD).href,
    plugin: layout === 'checkout' ? pathToFileURL(CHECKOUT_PLUGIN).href : pathToFileURL(join(shim, 'src', 'shim', 'bundler', 'index.js')).href,
    cwd: root
  }
  const run = spawnSync(process.execPath, [join(dir, 'probe.mjs'), JSON.stringify(probe)], { encoding: 'utf8', cwd: root, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })
  expect(run.status, run.stderr).toBe(0)
  const out = JSON.parse(run.stdout) as { text?: string, map?: string, errors?: string[] }
  return { text: neutral(out.text ?? '', layout), ...(out.map === undefined ? {} : { map: out.map }), ...(out.errors === undefined ? {} : { errors: out.errors }) }
}

/** The same text for either layout: no absolute path, no `node_modules/@orivon/shim/` prefix, forward slashes. */
function neutral (text: string, layout: 'checkout' | 'installed'): string {
  const root = (layout === 'checkout' ? REPOSITORY_ROOT : consumer).replaceAll('\\', '/').replace(/\/$/, '')
  return text.replaceAll('\\\\', '/').replaceAll(`${root}/`, '').replaceAll('node_modules/@orivon/shim/', '').replace(/(?:\.\.\/)+[^\s"]*?compile-entry-\w+\.js/g, 'ENTRY').replace(/compile-entry-\w+\.js/g, 'ENTRY')
}

/** Each module esbuild wrapped, with whether its wrapper opens with the "use strict" directive. */
function strictPlacement (text: string): string[] {
  const lines = text.split('\n')
  const found: string[] = []
  lines.forEach((line, at) => {
    const wrapper = /^\s*"([^"\n]+\.ts)"\((?:exports, module)?\) \{$/.exec(line)
    if (wrapper !== null) found.push(`${wrapper[1] ?? ''}: ${lines[at + 1]?.trim() === '"use strict";' ? 'strict' : 'sloppy'}`)
  })
  return found
}

/** Local names carry a number esbuild picks to dodge a clash, and compiling in two steps picks another: leave the number out. */
function withoutNumbering (text: string): string[] {
  return text.replace(/(?<=[A-Za-z_$])\d+\b/g, '').split('\n')
}

describe('an installed package compiles as the checkout does', () => {
  it.each(['iife', 'cjs', 'esm'] as const)('puts "use strict" on the same modules in %s output', (format) => {
    const installed = strictPlacement(compile('installed', MODULES, format, 'esnext').text)
    const checkout = strictPlacement(compile('checkout', MODULES, format, 'esnext').text)
    expect(installed.filter((placement) => placement.endsWith('strict')).length, 'the check has strict modules to compare').toBeGreaterThan(0)
    expect(installed).toEqual(checkout)
  }, 180_000)

  it('writes the same code, apart from the numbers esbuild puts after a local name', () => {
    for (const format of ['iife', 'cjs', 'esm'] as const) {
      expect(withoutNumbering(compile('installed', MODULES, format, 'esnext').text), format).toEqual(withoutNumbering(compile('checkout', MODULES, format, 'esnext').text))
    }
  }, 180_000)

  it('writes the same code below ES2022, where a class\'s fields are lowered, up to the order of parameter properties', () => {
    // A TypeScript constructor parameter property (`constructor (private cb: F)`) is assigned before esbuild's lowered field initialisers in one compile and after them in two.
    const installed = withoutNumbering(compile('installed', MODULES, 'cjs', 'es2020').text).sort()
    const checkout = withoutNumbering(compile('checkout', MODULES, 'cjs', 'es2020').text).sort()
    expect(installed).toEqual(checkout)
  }, 120_000)

  it('gives a class field define semantics and a plain call no `this`, whatever tsconfigRaw the port builds with', () => {
    // Written below the package's src/ like a shim module, so the plugin compiles it; esbuild alone would not. What it
    // measures runs as the module starts: esbuild lifts a module's functions out of the wrapper the directive opens.
    writeFileSync(join(shim, 'src', 'shim', 'compile-probe.ts'), [
      'export const log: string[] = []',
      'class Base { set value (next: number) { log.push(`setter ${next}`) } }',
      'class Derived extends Base { value = 1 }',
      'void new Derived()',
      'export const strict: boolean = (function (this: unknown) { return this === undefined })()'
    ].join('\n'))
    const entry = `const probe = require(${JSON.stringify(join(shim, 'src', 'shim', 'compile-probe.ts'))})\nconsole.log(JSON.stringify({ log: probe.log, strict: probe.strict }))\n`
    for (const tsconfigRaw of [undefined, { compilerOptions: { useDefineForClassFields: false, alwaysStrict: false } }]) {
      const { text } = compile('installed', entry, 'cjs', 'esnext', tsconfigRaw === undefined ? {} : { tsconfigRaw })
      writeFileSync(join(dir, 'compiled-probe.cjs'), text)
      const ran = spawnSync(process.execPath, [join(dir, 'compiled-probe.cjs')], { encoding: 'utf8' })
      expect(ran.status, ran.stderr).toBe(0)
      expect(JSON.parse(ran.stdout)).toEqual({ log: [], strict: true })
    }
  }, 60_000)

  it('leaves the port\'s own TypeScript to esbuild, even in a folder named src', () => {
    mkdirSync(join(consumer, 'src'), { recursive: true })
    writeFileSync(join(consumer, 'src', 'app.ts'), 'export const strict: boolean = (function (this: unknown) { return this === undefined })()\n')
    const { text } = compile('installed', `const app = require('./src/app.ts')\nconsole.log(JSON.stringify(app.strict))\n`, 'cjs', 'esnext')
    writeFileSync(join(dir, 'compiled-app.cjs'), text)
    const ran = spawnSync(process.execPath, [join(dir, 'compiled-app.cjs')], { encoding: 'utf8' })
    expect(ran.status, ran.stderr).toBe(0)
    expect(JSON.parse(ran.stdout)).toBe(false)
  }, 60_000)

  it('keeps the package\'s TypeScript as the source of a source map', () => {
    const { map } = compile('installed', "import 'electron'\n", 'cjs', 'esnext', { sourcemap: true })
    const parsed = JSON.parse(map ?? '{}') as { sources: string[], sourcesContent: string[] }
    const at = parsed.sources.findIndex((source) => source.endsWith('src/shim-electron/errors.ts'))
    expect(at).toBeGreaterThanOrEqual(0)
    // Only the original has a type alias: the compiled JavaScript does not.
    expect(parsed.sourcesContent[at]).toContain('export type ElectronShimReason')
  }, 60_000)

  it('reports a syntax error in the package\'s TypeScript with the file it is in', () => {
    writeFileSync(join(shim, 'src', 'shim', 'compile-broken.ts'), 'export const = 1\n')
    const { errors } = compile('installed', "import '@orivon/shim/compile-broken.js'\n", 'cjs', 'esnext')
    expect(errors?.some((error) => error.includes('compile-broken.ts'))).toBe(true)
  }, 60_000)

  it('lets a port\'s own onLoad for a package file win when its plugin is listed first', () => {
    const port = { filter: 'shim-electron[\\\\/]errors\\.ts$', append: '\nglobalThis.portLoadedThis = true\n' }
    const first = compile('installed', "import 'electron'\n", 'cjs', 'esnext', { port: { ...port, first: true } })
    const last = compile('installed', "import 'electron'\n", 'cjs', 'esnext', { port: { ...port, first: false } })
    expect(first.text).toContain('portLoadedThis')
    // esbuild runs the callbacks in plugin order and the first to return contents wins: listed after the shim's plugin, the port's never sees the file.
    expect(last.text).not.toContain('portLoadedThis')
  }, 60_000)
})
