// The package's TypeScript is compiled one way, wherever it lives and whatever route esbuild reached a file by. esbuild
// reads a tsconfig.json for no file below node_modules and attaches one only to a file its own resolver found, so it would
// compile the same file with `strict` (the "use strict" directive), a 2023 target (define semantics for class fields) and
// `verbatimModuleSyntax` in one build and without them in the next. The plugin compiles every `.ts` file of the package
// with those options (`shimTsconfigRaw`). These tests bundle the same modules from the checkout and from an installed
// layout and hold the two outputs equal, and bundle one file reached by two routes in both orders and hold those equal.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { INSTALL_TIMEOUT, installShim, REPOSITORY_ROOT } from './installed-layout.js'

const ESBUILD = fileURLToPath(import.meta.resolve('esbuild'))
const CHECKOUT_PLUGIN = join(REPOSITORY_ROOT, 'src', 'shim', 'bundler', 'index.js')
/** Modules that esbuild wraps (a `require()` of a module, or an `import` from a CommonJS one), where a directive is written. */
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

/** Where the files are. */
let real = ''
/** A link to `real`, which every path in these tests goes through: the project is reached by a name that is not its real directory, as a macOS temp dir (`/var` is `/private/var`) and a pnpm store are. esbuild reports the real path of every file it resolved. */
let dir = ''
let consumer = ''
let shim = ''

beforeAll(() => {
  real = mkdtempSync(join(tmpdir(), 'orivon-compile-'))
  dir = `${real}-link`
  symlinkSync(real, dir, 'junction')
  consumer = join(dir, 'consumer')
  shim = installShim(consumer, dirname(dirname(ESBUILD)))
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
}, INSTALL_TIMEOUT)
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  rmSync(real, { recursive: true, force: true })
})

/** Bundles `source` as the entry of the checkout or of the installed layout, and answers the bundle as text with its paths made layout-neutral (`text`) and as esbuild wrote it (`raw`). */
function compile (layout: 'checkout' | 'installed', source: string, format: Format, target: string, extra: Partial<Probe> = {}): { text: string, raw: string, map?: string, errors?: string[] } {
  // The entry lies in its project's folder in both, so its name under the virtual root is the same.
  const root = layout === 'checkout' ? REPOSITORY_ROOT : consumer
  const entry = join(root, `compile-entry-${format}.js`)
  writeFileSync(entry, source)
  const probe: Probe & { esbuild: string, plugin: string, cwd: string } = {
    entry, format, target, ...extra,
    esbuild: pathToFileURL(ESBUILD).href,
    plugin: layout === 'checkout' ? pathToFileURL(CHECKOUT_PLUGIN).href : pathToFileURL(join(shim, 'src', 'shim', 'bundler', 'index.js')).href,
    cwd: root
  }
  const run = spawnSync(process.execPath, [join(dir, 'probe.mjs'), JSON.stringify(probe)], { encoding: 'utf8', cwd: root, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })
  if (layout === 'checkout') rmSync(entry, { force: true })
  expect(run.status, run.stderr).toBe(0)
  const out = JSON.parse(run.stdout) as { text?: string, map?: string, errors?: string[] }
  return { text: neutral(out.text ?? ''), raw: out.text ?? '', ...(out.map === undefined ? {} : { map: out.map }), ...(out.errors === undefined ? {} : { errors: out.errors }) }
}

/**
 * The same text for either layout: no `node_modules/@orivon/shim/` prefix, forward slashes, and the entry under a placeholder wherever esbuild put it
 * (relative to the project, or absolute when it is on another drive). A path of the machine is not stripped here: the first test below holds the bundle free of one.
 */
function neutral (text: string): string {
  // The entry of the checkout lies below this repository's own tsconfig.json, whose `strict` opens the bundle with the directive.
  return text.replace(/^"use strict";\n/, '').replaceAll('\\\\', '/').replaceAll('node_modules/@orivon/shim/', '').replace(/(?:(?:\.\.\/)+|[A-Za-z]:\/)[^\s"]*?compile-entry-\w+\.js/g, 'ENTRY').replace(/compile-entry-\w+\.js/g, 'ENTRY')
}

/** Each module esbuild wrapped, with whether its wrapper opens with the "use strict" directive. The `orivon-shim-require:` ones are the plugin's generated CommonJS wrappers, which are no compile of a file. */
function strictPlacement (text: string): string[] {
  const lines = text.split('\n')
  const found: string[] = []
  lines.forEach((line, at) => {
    const wrapper = /^\s*"([^"\n]+\.ts)"\((?:exports, module)?\) \{$/.exec(line)
    if (wrapper !== null) found.push(`${wrapper[1] ?? ''}: ${lines[at + 1]?.trim() === '"use strict";' ? 'strict' : 'sloppy'}`)
  })
  return found
}

/** A path as it can be spelled in a bundle: as written, with forward slashes, and with backslashes escaped as a string holds them. */
function spellings (path: string): string[] {
  const bare = path.replace(/[\\/]$/, '')
  return [bare, bare.replaceAll('\\', '/'), bare.replaceAll('\\', '\\\\')]
}

describe('an installed package compiles as the checkout does', () => {
  it('puts no path of the machine that built it in the bundle, however the project is reached', () => {
    // A module of the plugin's own namespace (the wrapper of a require() of a local module) is named by the path it was given, and esbuild writes that name
    // in the module's key and in a comment above it: the home directory of whoever built the bundle, and a path that differs between two builds of one source.
    const installed = compile('installed', MODULES, 'iife', 'esnext').raw
    const checkout = compile('checkout', MODULES, 'iife', 'esnext').raw
    const own = [dir, real, consumer, realpathSync(consumer), realpathSync.native(consumer), realpathSync.native(real)]
    for (const place of own) for (const spelling of spellings(place)) expect(installed, `the installed bundle carries ${spelling}`).not.toContain(spelling)
    for (const spelling of [...spellings(REPOSITORY_ROOT), ...spellings(realpathSync.native(REPOSITORY_ROOT))]) expect(checkout, `the checkout bundle carries ${spelling}`).not.toContain(spelling)
    expect(installed).toContain('orivon-shim-require:src/shim/polyfills/assert.ts')
  }, 120_000)

  it.each(['iife', 'cjs', 'esm'] as const)('puts "use strict" on every module of the package it wraps, as the checkout does, in %s output', (format) => {
    const installed = strictPlacement(compile('installed', MODULES, format, 'esnext').text)
    const checkout = strictPlacement(compile('checkout', MODULES, format, 'esnext').text)
    expect(installed.filter((placement) => placement.endsWith('strict')).length, 'the check has strict modules to compare').toBeGreaterThan(0)
    expect(installed).toEqual(checkout)
    // The modules the alias table reaches (buffer, util) are among them, as are the ones a `require()` reaches (assert, vm, string_decoder).
    const wrapped = installed.filter((placement) => !placement.startsWith('orivon-shim-require:'))
    for (const module of ['buffer', 'util', 'assert', 'vm', 'string-decoder']) expect(wrapped, module).toContain(`src/shim/polyfills/${module}.ts: strict`)
    expect(wrapped.filter((placement) => placement.endsWith('sloppy'))).toEqual([])
  }, 180_000)

  it.each(['iife', 'esm'] as const)('compiles a file of the package one way, whichever of its two routes esbuild reaches first (%s)', (format) => {
    // `import 'util'` reaches polyfills/util.ts through the alias table, where the plugin resolves it; an import of its path reaches the
    // same file through esbuild's own resolver. esbuild loads a file once, with what the route that came first gave it, and meets the
    // import statements of one file in the order they are written. The `require()` of it wraps the module, so a directive is readable.
    const bundle = (layout: 'checkout' | 'installed', order: 'table first' | 'path first'): { text: string, util: string } => {
      const file = JSON.stringify(join(layout === 'checkout' ? REPOSITORY_ROOT : shim, 'src', 'shim', 'polyfills', 'util.ts'))
      const byTable = "import 'util'"
      const byPath = `import * as util from ${file}`
      const { raw, text, errors } = compile(layout, [...order === 'table first' ? [byTable, byPath] : [byPath, byTable], `globalThis.probe = [util, require(${file})]`].join('\n'), format, 'esnext')
      expect(errors, `${layout}, ${order}`).toBeUndefined()
      return { text: raw, util: strictPlacement(text).find((placement) => placement.includes('polyfills/util.ts')) ?? 'not wrapped' }
    }
    for (const layout of ['checkout', 'installed'] as const) {
      const tableFirst = bundle(layout, 'table first')
      const pathFirst = bundle(layout, 'path first')
      expect(tableFirst.util, `${layout}: the file is a wrapped module the check can read`).toMatch(/: (?:strict|sloppy)$/)
      expect(pathFirst.text, `${layout}: the order of the two imports changed the bundle`).toBe(tableFirst.text)
      expect(tableFirst.util, `${layout}: compiled with shimTsconfigRaw`).toMatch(/: strict$/)
    }
  }, 180_000)

  // Where the directive stands is held above; a third package's wrapper takes it from the tsconfig.json of the project around it.
  const plain = (text: string): string => text.replace(/^\s*"use strict";\n/gm, '')

  it('writes the same code', () => {
    for (const format of ['iife', 'cjs', 'esm'] as const) {
      expect(plain(compile('installed', MODULES, format, 'esnext').text), format).toEqual(plain(compile('checkout', MODULES, format, 'esnext').text))
    }
  }, 180_000)

  it('writes the same code below ES2022, where a class\'s fields are lowered', () => {
    expect(plain(compile('installed', MODULES, 'cjs', 'es2020').text)).toEqual(plain(compile('checkout', MODULES, 'cjs', 'es2020').text))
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
