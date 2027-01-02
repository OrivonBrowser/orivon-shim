// The options of the plugin, each with a fixture app: `modules: 'shared'` (stubs over the one runtime of a built
// Electron app), `role` (which `process` a bundle sees), `dirname` (what `__dirname` and `__filename` answer) and
// `standIns` (a package's unmapped built-in or native addon throws when required, and is listed). Every one is off
// until it is given: the first tests hold a bundle built with no option to the bytes it had without them.

import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import type { BuildOptions, Plugin, PluginBuild } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RUNTIME_GLOBAL } from '../../../shim-electron/seams.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import type { ShimPluginOptions, StandIn } from '../esbuild-plugin.js'
import { PAGE_ONLY } from '../plugin-options.js'
import { REPOSITORY_ROOT } from './installed-layout.js'
import { APP_PATH, MAIN_DIRNAME, runBundles } from './run-bundles.js'

type Format = 'iife' | 'esm'
const FORMATS: readonly Format[] = ['iife', 'esm']
const EXAMPLE = fileURLToPath(new URL('../../../../examples/node-server/server.mjs', import.meta.url))

let dir = ''
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-options-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

/** Writes a fixture app's files below a folder of its own and answers that folder. */
function app (name: string, files: Record<string, string>): string {
  const root = join(dir, name)
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  return root
}

/** Bundles `entry` of the app at `root` with the plugin given `options`, or with no argument at all for `undefined`. */
async function bundle (root: string, entry: string, options: ShimPluginOptions | undefined, format: Format = 'iife', more: BuildOptions = {}): Promise<{ text: string, inputs: string[] }> {
  const built = await esbuild.build({
    entryPoints: [join(root, entry)], absWorkingDir: root, bundle: true, platform: 'node', format, write: false, metafile: true, logLevel: 'silent',
    plugins: [options === undefined ? orivonShimPlugin() : orivonShimPlugin(options)], ...more
  })
  return { text: built.outputFiles?.[0]?.text ?? '', inputs: Object.keys(built.metafile?.inputs ?? {}) }
}

async function failure (root: string, entry: string, options: ShimPluginOptions | undefined): Promise<string[]> {
  const error = await bundle(root, entry, options).then(() => undefined, (thrown: esbuild.BuildFailure) => thrown)
  return error?.errors.map((each) => each.text) ?? []
}

/** How many times `needle` is in `text`. */
function count (text: string, needle: string): number {
  return text.split(needle).length - 1
}

/** What a plugin registers and what it does to the options it was handed, read without running a build. */
function registrations (plugin: Plugin): { hooks: string[], options: BuildOptions } {
  const hooks: string[] = []
  const options: BuildOptions = {}
  const record = (kind: string) => (given: { filter: RegExp, namespace?: string }): void => { hooks.push(`${kind} ${given.namespace ?? 'any'} ${given.filter.source}`) }
  void plugin.setup({
    initialOptions: options,
    onResolve: record('onResolve'),
    onLoad: record('onLoad'),
    onStart: () => { hooks.push('onStart') },
    onEnd: () => { hooks.push('onEnd') }
  } as unknown as PluginBuild)
  return { hooks, options }
}

/** A bundle without the module that names the program (program-identity.ts), which every build with one entry carries. */
function unnamed (text: string): string {
  return text.replace(/^[ \t]*\/\/ orivon-shim-entry:only\n[\s\S]*?\n\n/m, '')
}

describe('with no option', () => {
  it('writes the example app\'s bundle as it does with every option at its default', async () => {
    const options: BuildOptions = { entryPoints: [EXAMPLE], absWorkingDir: REPOSITORY_ROOT, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent' }
    const none = await esbuild.build({ ...options, plugins: [orivonShimPlugin()] })
    const defaults = await esbuild.build({ ...options, plugins: [orivonShimPlugin({ modules: 'bundled' })] })
    expect(none.outputFiles?.[0]?.text).toContain('src/shim/fs/fs.ts')
    expect(defaults.outputFiles?.[0]?.text).toBe(none.outputFiles?.[0]?.text)
  }, 60_000)

  it('leaves a bundle that names process, __dirname and no built-in as esbuild alone writes it but for the program\'s name, and so does role without shared modules', async () => {
    const root = app('neutral', {
      'main.js': "import { where } from './lib/where.js'\nglobalThis.out = [typeof process, process.type, __dirname, __filename, where]\n",
      'lib/where.js': 'export const where = __dirname\n'
    })
    const build: BuildOptions = { entryPoints: [join(root, 'main.js')], absWorkingDir: root, bundle: true, platform: 'node', format: 'iife', write: false, logLevel: 'silent' }
    const alone = (await esbuild.build(build)).outputFiles?.[0]?.text
    expect(alone).toContain('__dirname')
    const named = (await bundle(root, 'main.js', undefined)).text
    expect(named).toContain('// orivon-shim-entry:only')
    expect(unnamed(named)).toBe(alone)
    expect(unnamed((await bundle(root, 'main.js', { role: 'main' })).text)).toBe(alone)
  })

  it('registers no hook of an option and leaves the build\'s options as they were given', () => {
    const optional = /orivon-shim-(?:shared|stand-in|free)|\\\.node/
    const none = registrations(orivonShimPlugin())
    // Every build is offered the `Atomics.wait` module, which resolves to an empty one where nothing names it.
    const atomics = expect.stringMatching(/[\\/]polyfills[\\/]atomics-wait\.ts$/)
    expect(none.options).toEqual({ inject: [atomics] })
    expect(none.hooks.filter((hook) => optional.test(hook))).toEqual([])
    const all = registrations(orivonShimPlugin({ modules: 'shared', role: 'main', dirname: 'main-folder', standIns: [] }))
    expect(all.options.inject).toHaveLength(2)
    expect(all.options.inject).toContainEqual(atomics)
    // What the options add is what is left once each hook of a plugin with none is taken out.
    const added = [...all.hooks]
    // `dirname` leaves out the bundling of children and the main role the warning about browser builds, so the plain
    // plugin is read with both out too.
    for (const hook of registrations(orivonShimPlugin({ dirname: 'main-folder', builds: 'node' })).hooks) {
      expect(added).toContain(hook)
      added.splice(added.indexOf(hook), 1)
    }
    expect(added.length).toBeGreaterThanOrEqual(6)
  })
})

describe('modules: shared', () => {
  const SOURCE = [
    "import { readFile } from 'fs'",
    "import path from 'node:path'",
    "import * as events from 'events'",
    "const { app } = require('electron')",
    "const again = require('node:fs')",
    "globalThis.out = { read: typeof readFile, joined: path.join('a', 'b'), emitter: typeof events.EventEmitter, app: app.name, one: again.readFile === readFile }"
  ].join('\n')

  it.each(FORMATS)('holds no built-in and no electron, each a stub over the runtime\'s require (%s)', async (format) => {
    const root = app(`shared-${format}`, { 'main.js': SOURCE })
    const { text, inputs } = await bundle(root, 'main.js', { modules: 'shared' }, format)
    // Shared modules carry the async context unasked (`asyncContext`), and a program that names no `Atomics.wait` gets
    // the empty module in its place.
    const added = inputs.filter((input) => input.endsWith('src/shim/async-context/carrier.ts') || input.startsWith('orivon-shim-no-atomics-wait:'))
    expect(added.map((input) => input.slice(input.lastIndexOf('/') + 1)).sort()).toEqual(['carrier.ts', 'orivon-shim-no-atomics-wait:orivon-shim-wait'])
    // The module behind the free name `process` is an input of every such build, and in no bundle that never names it.
    // An `import` of a module whose object answers names it does not own goes through the ES module over the module's stub
    // (shared-names.test.ts); neither `fs` nor `path` is one, since each answers every name Node's has.
    expect(inputs.filter((input) => !added.includes(input)).sort()).toEqual([
      'main.js', 'orivon-shim-entry:only', 'orivon-shim-free:process',
      'orivon-shim-shared:electron', 'orivon-shim-shared:events', 'orivon-shim-shared:fs', 'orivon-shim-shared:path'
    ])
    expect(text).not.toContain('runtime.process')
    // One stub a module, whichever of its two names an import wrote and however it is reached, and its body is the seam's.
    expect(count(text, `module.exports = globalThis.${RUNTIME_GLOBAL}.runtime.require("fs");`)).toBe(1)
    expect(count(text, `globalThis.${RUNTIME_GLOBAL}.runtime.require(`)).toBe(4)
    expect(text).not.toContain('node:fs')
    const ran = runBundles(dir, [{ text, format }])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({ read: 'function', joined: 'a/b', emitter: 'function', app: 'stand-in app', one: true })
    expect([...ran.asked ?? []].sort()).toEqual(['electron', 'events', 'fs', 'path'])
  })

  it('asks the runtime for a module when the bundle first needs it, not as the bundle loads', async () => {
    const root = app('shared-lazy', { 'main.js': "globalThis.out = { later: () => require('fs') }\n" })
    const { text } = await bundle(root, 'main.js', { modules: 'shared' })
    expect(runBundles(dir, [{ text, format: 'iife' }]).asked).toEqual([])
  })

  it('keeps node:sqlite and its engine in the bundle that opens a database', async () => {
    const root = app('shared-sqlite', { 'main.js': "import 'orivon-node-shim/sqlite-ready'\nimport { DatabaseSync } from 'node:sqlite'\nimport { join } from 'node:path'\nglobalThis.out = [DatabaseSync, join]\n" })
    const { text, inputs } = await bundle(root, 'main.js', { modules: 'shared' }, 'esm', { nodePaths: [join(REPOSITORY_ROOT, 'node_modules')] })
    expect(inputs.some((input) => input.endsWith('src/shim/sqlite/index.ts'))).toBe(true)
    expect(inputs.some((input) => input.endsWith('@sqlite.org/sqlite-wasm/dist/index.mjs'))).toBe(true)
    expect(inputs).toContain('orivon-shim-shared:path')
    expect(text).not.toMatch(/runtime\.require\("(?:node:)?sqlite"\)/)
  }, 60_000)

  it('names none of the shim\'s own files as one AsyncLocalStorage does not follow an await in', async () => {
    const root = app('shared-sqlite-warnings', { 'main.js': "import { DatabaseSync } from 'node:sqlite'\nglobalThis.out = DatabaseSync\n" })
    const built = await esbuild.build({ entryPoints: [join(root, 'main.js')], absWorkingDir: root, bundle: true, platform: 'browser', format: 'esm', outfile: join(root, 'out.js'), write: false, logLevel: 'silent', nodePaths: [join(REPOSITORY_ROOT, 'node_modules')], plugins: [orivonShimPlugin({ modules: 'shared' })] })
    // The database names the sync helper, which a build that writes nothing always says.
    expect(built.warnings.filter((warning) => warning.id !== 'orivon-shim-sync-agent')).toEqual([])
  }, 60_000)

  it('fails on an unmapped built-in of the app\'s own, in the words it has without the option', async () => {
    const root = app('shared-unmapped', { 'main.js': "import 'node:no-such-builtin-a'\n" })
    expect(await failure(root, 'main.js', { modules: 'shared' })).toEqual([`'node:no-such-builtin-a' is a Node builtin the Orivon shim has no module for (imported from ${join(root, 'main.js')}); see src/shim/module-map.ts`])
  })
})

describe('role', () => {
  const SOURCE = [
    "import fromModule from 'node:process'",
    "const required = require('process')",
    'function shadowed (process) { return process.type }',
    'globalThis.out = {',
    '  type: process.type, kind: typeof process, argv: process.argv.length, resources: process.resourcesPath ?? null,',
    "  same: fromModule === process && required === process, shadowed: shadowed({ type: 'mine' }), realm: globalThis.process.type ?? null",
    '}'
  ].join('\n')
  const SEEN = { kind: 'object', same: true, shadowed: 'mine', realm: null }

  it.each(FORMATS)('gives main a process of its own: the free name and the process module, read from the runtime once (%s)', async (format) => {
    const root = app(`role-main-${format}`, { 'main.js': SOURCE })
    const { text } = await bundle(root, 'main.js', { modules: 'shared', role: 'main' }, format)
    expect(count(text, `globalThis.${RUNTIME_GLOBAL}.runtime.process("main")`)).toBe(1)
    const ran = runBundles(dir, [{ text, format }])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({ ...SEEN, type: 'browser', argv: 1, resources: '/orivon/app/.orivon/install' })
    expect(ran.asked).toEqual([])
  })

  it.each([['preload', 'renderer'], ['page', 'renderer'], ['process', 'utility']] as const)('gives %s the process the runtime answers for it, whose type is %s', async (role, type) => {
    const root = app(`role-${role}`, { 'main.js': SOURCE })
    const { text } = await bundle(root, 'main.js', { modules: 'shared', role })
    expect(count(text, `runtime.process("${role}")`)).toBe(1)
    expect(runBundles(dir, [{ text, format: 'iife' }]).out).toMatchObject({ ...SEEN, type, resources: null })
  })

  it.each(FORMATS)('gives main a console of its own: the free name and the console module, and no other role one (%s)', async (format) => {
    const root = app(`role-console-${format}`, { 'main.js': [
      "import fromModule from 'node:console'",
      "const required = require('console')",
      'function shadowed (console) { return console }',
      "globalThis.out = { name: console.whose ?? null, same: fromModule === console && required === console, shadowed: shadowed('mine'), realm: globalThis.console.whose ?? null }"
    ].join('\n') })
    const { text } = await bundle(root, 'main.js', { modules: 'shared', role: 'main' }, format)
    expect(count(text, `globalThis.${RUNTIME_GLOBAL}.runtime.console("main")`)).toBe(1)
    const ran = runBundles(dir, [{ text, format }])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({ name: 'main', same: true, shadowed: 'mine', realm: null })
    expect((await bundle(root, 'main.js', { modules: 'shared', role: 'page' }, format)).text).not.toContain('runtime.console(')
  })

  it.each(FORMATS)('lets main assign the name console, as Node does, and every file of main reads what it was given (%s)', async (format) => {
    const root = app(`role-console-assigned-${format}`, {
      // The forms packages use: Emscripten's guard (vscode-oniguruma, excalidraw), and a declaration of the file's own.
      'assigns.js': 'const é = "é"; if (typeof nothing === "undefined") console = { whose: "assigned" }; function local (console) { console = 1 }\n',
      'declares.js': 'var console = console || { whose: "declared" }\nmodule.exports = console.whose\n',
      'main.js': ["require('./assigns.js')", "const declared = require('./declares.js')", 'globalThis.out = { name: console.whose, declared, realm: globalThis.console.whose ?? null }'].join('\n')
    })
    const { text } = await bundle(root, 'main.js', { modules: 'shared', role: 'main' }, format)
    const ran = runBundles(dir, [{ text, format }])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({ name: 'assigned', declared: 'declared', realm: null })
  })

  it('leaves the text of a function of main as it was written, and drops console where the build says to', async () => {
    const root = app('role-console-text', {
      'assigns.js': 'if (typeof nothing === "undefined") console = {}\n',
      'main.js': ["require('./assigns.js')", 'const sent = () => { console.log("sent") }', 'globalThis.out = String(sent)', 'if (globalThis.never) console.info("dropped")'].join('\n')
    })
    const kept = (await bundle(root, 'main.js', { modules: 'shared', role: 'main' })).text
    expect(runBundles(dir, [{ text: kept, format: 'iife' }]).out).toContain('console.log("sent")')
    expect((await bundle(root, 'main.js', { modules: 'shared', role: 'main' }, 'iife', { drop: ['console'] })).text).not.toContain('"dropped"')
  })

  it.each(FORMATS)('gives main the electron module without what only a page has, by which a package tells where it runs (%s)', async (format) => {
    const source = [
      "import all, { app } from 'electron'",
      "import * as named from 'electron/main'",
      "const required = require('electron')",
      "const page = ['ipcRenderer', 'contextBridge', 'webFrame', 'webUtils']",
      'globalThis.out = {',
      '  app: required.app === app && all.app === app && named.app === app,',
      '  page: page.filter((name) => required[name] !== undefined || named[name] !== undefined || name in required),',
      '  keys: Object.keys(required).filter((name) => page.includes(name))',
      '}'
    ].join('\n')
    const root = app(`role-electron-${format}`, { 'main.js': source })
    const { text } = await bundle(root, 'main.js', { modules: 'shared', role: 'main' }, format)
    const ran = runBundles(dir, [{ text, format }])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({ app: true, page: [], keys: [] })
    expect((await bundle(root, 'main.js', { modules: 'shared', role: 'page' }, format)).text).toContain(`module.exports = globalThis.${RUNTIME_GLOBAL}.runtime.require("electron");`)
  })

  it('leaves out of main what the list of the exports gives to a page alone', () => {
    const listed = JSON.parse(readFileSync(new URL('../../../shim-electron/generated/electron-exports.json', import.meta.url), 'utf8')) as { exports: Array<{ name: string, process: string[] }> }
    expect([...PAGE_ONLY].sort()).toEqual(listed.exports.filter(({ process }) => process.join() === 'renderer').map(({ name }) => name).sort())
  })

  it('is page where none is given', async () => {
    const root = app('role-default', { 'main.js': 'globalThis.out = process.type\n' })
    expect((await bundle(root, 'main.js', { modules: 'shared' })).text).toContain('runtime.process("page")')
  })

  it('leaves a bundle that never names process without one', async () => {
    const root = app('role-unused', { 'main.js': 'globalThis.out = 1\n' })
    expect((await bundle(root, 'main.js', { modules: 'shared', role: 'main' })).text).not.toContain('runtime.process')
  })
})

describe('dirname', () => {
  const FILES = {
    'src/main/index.js': "import './lib/deep.js'\nimport '../../root.js'\nimport 'packaged'\nimport '../../../outside/shared.js'\nglobalThis.out.index = [__dirname, __filename]\n",
    'src/main/lib/deep.js': 'globalThis.out = { deep: [__dirname, __filename] }\n',
    'root.js': 'globalThis.out.root = [__dirname, __filename]\n',
    'node_modules/packaged/index.js': 'globalThis.out.packaged = [__dirname, __filename]\n',
    '../outside/shared.js': 'globalThis.out.outside = [__dirname, __filename]\n'
  }

  it.each(FORMATS)('main-folder gives every module the built main\'s folder, read from the boot config as the bundle runs (%s)', async (format) => {
    const root = app(`dirname-main-${format}/app`, FILES)
    const { text } = await bundle(root, 'src/main/index.js', { dirname: 'main-folder' }, format)
    expect(text).not.toContain(MAIN_DIRNAME)
    expect(runBundles(dir, [{ text, format }]).out).toEqual({
      deep: [MAIN_DIRNAME, `${MAIN_DIRNAME}/deep.js`],
      root: [MAIN_DIRNAME, `${MAIN_DIRNAME}/root.js`],
      packaged: [MAIN_DIRNAME, `${MAIN_DIRNAME}/index.js`],
      outside: [MAIN_DIRNAME, `${MAIN_DIRNAME}/shared.js`],
      index: [MAIN_DIRNAME, `${MAIN_DIRNAME}/index.js`]
    })
  })

  it('main-folder keeps packages apart whose files have one name, where the program reads require.cache', async () => {
    const root = app('dirname-main-same-name/app', {
      'src/main/index.js': "const main = require.main\nglobalThis.out = { one: require('one')(), two: require('two')(), again: require('one')(), main: main === module, filename: main.filename, kept: Object.keys(require.cache).length }\n",
      'node_modules/one/index.js': "const two = require('two')\nmodule.exports = () => `one, with ${two()}`\n",
      'node_modules/two/index.js': "module.exports = () => 'two'\n"
    })
    const { text } = await bundle(root, 'src/main/index.js', { dirname: 'main-folder' }, 'iife')
    expect(runBundles(dir, [{ text, format: 'iife' }]).out).toEqual({ one: 'one, with two', two: 'two', again: 'one, with two', main: true, filename: `${MAIN_DIRNAME}/index.js`, kept: 3 })
  })

  it.each(FORMATS)('source-folder gives each module its own folder, mirrored under the app path (%s)', async (format) => {
    const root = app(`dirname-source-${format}/app`, FILES)
    const { text } = await bundle(root, 'src/main/index.js', { dirname: 'source-folder', appRoot: root }, format)
    expect(text).not.toContain(APP_PATH)
    expect(text).not.toContain(dir)
    expect(runBundles(dir, [{ text, format }]).out).toEqual({
      deep: [`${APP_PATH}/src/main/lib`, `${APP_PATH}/src/main/lib/deep.js`],
      root: [APP_PATH, `${APP_PATH}/root.js`],
      packaged: [`${APP_PATH}/node_modules/packaged`, `${APP_PATH}/node_modules/packaged/index.js`],
      // A file outside the app's folder is named from its own folder, behind a hash of the way there.
      outside: [`${APP_PATH}/outside/0dd`, `${APP_PATH}/outside/0dd/shared.js`].map((path) => path.replace('0dd', createHash('sha256').update('../outside').digest('hex').slice(0, 8))),
      index: [`${APP_PATH}/src/main`, `${APP_PATH}/src/main/index.js`]
    })
  })

  it('takes the build\'s working folder for the app\'s folder where appRoot is not given', async () => {
    const root = app('dirname-cwd', { 'src/main.js': 'globalThis.out = __dirname\n' })
    const { text } = await bundle(root, 'src/main.js', { dirname: 'source-folder' })
    expect(runBundles(dir, [{ text, format: 'iife' }]).out).toBe(`${APP_PATH}/src`)
  })

  it('binds only a name the module leaves free, after its hashbang and its directive, in JavaScript and TypeScript', async () => {
    const root = app('dirname-careful', {
      'main.js': [
        "import { pair } from './own.js'", "import strict from './strict.cjs'", "import { dir } from './bin.js'", "import { inner } from './param.js'", "import { typed } from './typed.ts'",
        "globalThis.out = { pair, strict, dir, inner: inner('given'), typed }"
      ].join('\n'),
      // The module's own declaration stands; the other name is still bound.
      'own.js': "const __dirname = '/mine'\nexport const pair = [__dirname, __filename]\n",
      // A function called plainly has no `this` only while the directive is one.
      'strict.cjs': "// a header\n'use strict'\nmodule.exports = [(function () { return this === undefined })(), __dirname]\n",
      'bin.js': '#!/usr/bin/env node\n/* a header */\nexport const dir = __dirname\n',
      'param.js': 'export function inner (__dirname) { return __dirname }\n',
      'typed.ts': 'export const typed: string = __filename\n'
    })
    const { text } = await bundle(root, 'main.js', { dirname: 'source-folder', appRoot: root })
    expect(runBundles(dir, [{ text, format: 'iife' }]).out).toEqual({
      pair: ['/mine', `${APP_PATH}/own.js`], strict: [true, APP_PATH], dir: APP_PATH, inner: 'given', typed: `${APP_PATH}/typed.ts`
    })
    // own.js, strict.cjs, bin.js and typed.ts each bind one name; param.js binds none.
    expect(count(unnamed(text), `globalThis.${RUNTIME_GLOBAL}.env.config.appPath`)).toBe(4)
  })

  it('leaves a module that names neither to the build, so another plugin\'s onLoad still gets it', async () => {
    const root = app('dirname-untouched', { 'main.js': "import './plain.js'\nglobalThis.out = __dirname\n", 'plain.js': 'globalThis.plain = 1\n' })
    const seen: string[] = []
    const mine: Plugin = { name: 'mine', setup (build) { build.onLoad({ filter: /\.js$/ }, (args) => { seen.push(args.path.slice(root.length + 1)); return undefined }) } }
    await esbuild.build({ entryPoints: [join(root, 'main.js')], bundle: true, write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ dirname: 'main-folder' }), mine] })
    // The first two are the walk that looks for what the program asks for (context-step.ts), which runs the other
    // plugins; the build itself hands this one `plain.js` alone.
    expect(seen).toEqual(['main.js', 'plain.js', 'plain.js'])
  })
})

describe('apart', () => {
  const FILES = {
    'src/main/index.js': [
      "require('./lib/deep.js')", "const worker = '/workers/main.js'",
      "globalThis.out = { literal: require.resolve('../../workers/main.js'), index: require.resolve('..' + worker), deep: globalThis.deep }"
    ].join('\n'),
    // Asks for the program and starts nothing.
    'src/main/lib/deep.js': "const name = './x.js'\nrequire.resolve('../../../workers/main.js')\nglobalThis.deep = require.resolve(name)\n",
    // A bundle that held it would not build.
    'workers/main.js': "require('no-such-package')\n"
  }
  const APART = ['workers/main.js']

  it.each(FORMATS)('answers a named file\'s path and does not hold it, and one named at run time is asked of the page\'s runtime from the module\'s folder (%s)', async (format) => {
    const root = app(`apart-${format}/app`, FILES)
    const { text } = await bundle(root, 'src/main/index.js', { dirname: 'source-folder', appRoot: root, apart: APART }, format)
    expect(text).not.toContain('no-such-package')
    const ran = runBundles(dir, [{ text, format }])
    expect(ran.stderr).toBe('')
    expect(ran.out).toEqual({
      literal: `${APP_PATH}/workers/main.js`,
      index: `resolved:${APP_PATH}/src/main|../workers/main.js`,
      deep: `resolved:${APP_PATH}/src/main/lib|./x.js`
    })
  }, 60_000)

  it('leaves a file that is not named to the bundle', async () => {
    const root = app('apart-none/app', FILES)
    await expect(bundle(root, 'src/main/index.js', { dirname: 'source-folder', appRoot: root })).rejects.toThrow('no-such-package')
  }, 60_000)

  it('does not build a named file as a child, nor read it for what the app uses', async () => {
    const root = app('apart-child/app', {
      'main.js': "const { fork } = require('child_process')\nfork(require.resolve('./worker.js'))\n",
      'worker.js': "require('no-such-package')\nrequire('async_hooks')\n"
    })
    const children: Array<{ name: string, path: string }> = []
    const { text } = await bundle(root, 'main.js', { apart: ['worker.js'], children }, 'iife', { write: true, outfile: join(root, 'dist/out.js') })
    expect(children).toEqual([])
    expect(text).toBe('')
    expect(readFileSync(join(root, 'dist/out.js'), 'utf8')).not.toContain('no-such-package')
  }, 120_000)

  it('refuses a path that is no file', async () => {
    const root = app('apart-missing/app', { 'main.js': '' })
    expect(await failure(root, 'main.js', { apart: ['nowhere.js'] })).toEqual([expect.stringContaining('apart: no file nowhere.js')])
  }, 60_000)

  it('asks the page\'s runtime from the built main\'s folder under main-folder', async () => {
    const root = app('resolve-main/app', FILES)
    const { text } = await bundle(root, 'src/main/index.js', { dirname: 'main-folder', apart: APART })
    expect(runBundles(dir, [{ text, format: 'iife' }]).out).toMatchObject({ index: `resolved:${MAIN_DIRNAME}|../workers/main.js`, deep: `resolved:${MAIN_DIRNAME}|./x.js` })
  }, 60_000)
})

describe('standIns', () => {
  const PACKAGE = {
    'node_modules/clustered/index.js': "exports.load = () => require('node:no-such-builtin-a')\nexports.native = () => require('./build/Release/addon.node')\nexports.other = () => require(\"node:no-such-builtin-b\")\n",
    'node_modules/clustered/build/Release/addon.node': '\u007fELF'
  }
  const CAUGHT = "const caught = (run) => { try { run(); return 'no throw' } catch (error) { return [error.code, error.message] } }\n"

  it.each(FORMATS)('makes a package\'s unmapped built-in or native addon a module that throws by name when required, and lists each (%s)', async (format) => {
    const root = app(`stand-ins-${format}`, { ...PACKAGE, 'main.js': `import pkg from 'clustered'\n${CAUGHT}globalThis.out = { load: caught(pkg.load), native: caught(pkg.native), other: caught(pkg.other) }\n` })
    const standIns: StandIn[] = []
    const { text } = await bundle(root, 'main.js', { standIns }, format)
    const file = join(root, 'node_modules', 'clustered', 'index.js')
    expect(standIns).toEqual([
      { kind: 'builtin', name: 'node:no-such-builtin-a', file, line: 1 },
      { kind: 'addon', name: './build/Release/addon.node', file, line: 2 },
      { kind: 'builtin', name: 'node:no-such-builtin-b', file, line: 3 }
    ])
    expect(text).not.toContain(dir)
    const ran = runBundles(dir, [{ text, format }])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.out).toEqual({
      load: ['MODULE_NOT_FOUND', "'node:no-such-builtin-a' is a Node builtin the Orivon shim has no module for"],
      native: ['MODULE_NOT_FOUND', "'clustered/build/Release/addon.node' is a native addon, which a bundle does not hold"],
      other: ['MODULE_NOT_FOUND', "'node:no-such-builtin-b' is a Node builtin the Orivon shim has no module for"]
    })
  })

  it('throws as the importing module loads when a package imports one, whatever names it asks for', async () => {
    const root = app('stand-ins-import', {
      'node_modules/imports/package.json': '{ "name": "imports", "main": "index.mjs" }',
      'node_modules/imports/index.mjs': "import { isPrimary } from 'node:no-such-builtin-a'\nexport const primary = isPrimary\n",
      'main.js': "globalThis.out = 'before'\nimport('imports').then(() => { globalThis.out = 'loaded' }, (error) => { globalThis.out = error.message })\n"
    })
    const standIns: StandIn[] = []
    const { text } = await bundle(root, 'main.js', { standIns }, 'esm')
    expect(standIns).toEqual([{ kind: 'builtin', name: 'node:no-such-builtin-a', file: join(root, 'node_modules', 'imports', 'index.mjs'), line: 1 }])
    expect(runBundles(dir, [{ text, format: 'esm' }]).out).toBe("'node:no-such-builtin-a' is a Node builtin the Orivon shim has no module for")
  })

  it('leaves the app\'s own unmapped built-in the build error it is, in the same words, and its own .node file esbuild\'s error', async () => {
    const root = app('stand-ins-own', { 'builtin.js': "import 'node:no-such-builtin-a'\n", 'native.js': "require('./addon.node')\n", 'addon.node': '\u007fELF' })
    const standIns: StandIn[] = []
    expect(await failure(root, 'builtin.js', { standIns })).toEqual([`'node:no-such-builtin-a' is a Node builtin the Orivon shim has no module for (imported from ${join(root, 'builtin.js')}); see src/shim/module-map.ts`])
    const native = await failure(root, 'native.js', { standIns })
    expect(native).toEqual(await failure(root, 'native.js', undefined))
    expect(native[0]).toContain('No loader is configured for ".node" files')
    expect(standIns).toEqual([])
  })

  it('fails on a package\'s unmapped built-in where the option is not given, as before', async () => {
    const root = app('stand-ins-off', { ...PACKAGE, 'main.js': "import pkg from 'clustered'\nglobalThis.out = pkg\n" })
    const errors = await failure(root, 'main.js', undefined)
    expect(errors).toContain(`'node:no-such-builtin-a' is a Node builtin the Orivon shim has no module for (imported from ${join(root, 'node_modules', 'clustered', 'index.js')}); see src/shim/module-map.ts`)
  })

  it('holds the stand-ins of the build that ran last', async () => {
    const root = app('stand-ins-again', { ...PACKAGE, 'main.js': "import pkg from 'clustered'\nglobalThis.out = pkg\n", 'plain.js': 'globalThis.out = 1\n' })
    const standIns: StandIn[] = []
    const plugin = orivonShimPlugin({ standIns })
    const build = async (entry: string): Promise<unknown> => await esbuild.build({ entryPoints: [join(root, entry)], bundle: true, platform: 'node', write: false, logLevel: 'silent', plugins: [plugin] })
    await build('main.js')
    await build('main.js')
    expect(standIns).toHaveLength(3)
    await build('plain.js')
    expect(standIns).toEqual([])
  })
})
