// The words that make a bundle load a module of the shim (named-features.ts): each is bundled from an app file, as an ES
// module and as a CommonJS one, plain and minified, and run in a fresh Node that has the page's `process` installed, the
// way the preload installs it. Where Node answers the same question, its answer is the measure.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import type { BuildOptions } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import type { ShimPluginOptions } from '../esbuild-plugin.js'

const GLOBALS = fileURLToPath(new URL('../../globals.ts', import.meta.url))
const NODE_MODULES = fileURLToPath(new URL('../../../../node_modules', import.meta.url))

let dir = ''
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-features-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const PAGE = `import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } from ${JSON.stringify(GLOBALS)}
installGlobals({ node: NODE_IDENTITY, root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR }, globalThis)
`

interface Built { readonly inputs: string[], readonly text: string, readonly out: unknown }

let count = 0

/** Bundles `files` (the first is the entry, preceded by the page's preload) with the plugin, runs it, and answers what it left at `globalThis.out`. */
async function run (files: Record<string, string>, more: BuildOptions = {}, options: ShimPluginOptions = {}): Promise<Built> {
  const root = join(dir, String(count++))
  const all = { 'page.mjs': `import './setup.mjs'\nimport './${Object.keys(files)[0]!}'\nsetTimeout(() => console.log(JSON.stringify(globalThis.out)), 50)\n`, 'setup.mjs': PAGE, ...files }
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  const built = await esbuild.build({
    entryPoints: [join(root, 'page.mjs')], absWorkingDir: root, bundle: true, platform: 'node', format: 'esm', write: false, metafile: true, logLevel: 'silent',
    nodePaths: [NODE_MODULES], banner: { js: 'globalThis.self = globalThis;' }, plugins: [orivonShimPlugin(options)], ...more
  })
  const text = built.outputFiles?.[0]?.text ?? ''
  const file = join(root, 'bundle.mjs')
  writeFileSync(file, text)
  const ran = spawnSync(process.execPath, ['--no-warnings', file], { encoding: 'utf8', cwd: root, maxBuffer: 1 << 24 })
  if (ran.status !== 0) throw new Error(`the bundle failed: ${ran.stderr.slice(0, 2000)}`)
  return { inputs: Object.keys(built.metafile!.inputs), text, out: JSON.parse(ran.stdout.trim().split('\n').at(-1) ?? 'null') as unknown }
}

const held = (built: { inputs: string[] }, part: string): boolean => built.inputs.some((input) => input.endsWith(part))

/** `body` as an app file of each module kind: it sets `globalThis.out`. A CommonJS one also reads `module.exports`, which an added `import` would break. */
const KINDS: Readonly<Record<string, (body: string) => Record<string, string>>> = {
  'ES module': (body) => ({ 'app.mjs': `export const marker = 1\n${body}\n` }),
  'CommonJS': (body) => ({ 'app.js': `module.exports = { marker: 1 }\n${body}\n` })
}
const VARIANTS = Object.keys(KINDS).flatMap((kind) => [false, true].map((minify) => [kind, minify] as const))

describe.each(VARIANTS)('an app file (%s, minified: %s)', (kind, minify) => {
  const bundle = (body: string) => run(KINDS[kind]!(body), { minify })

  it('that names getBuiltinModule gets every built-in Node has, loaded when asked for', async () => {
    const ids = builtinModules.filter((id) => !id.startsWith('node:'))
    const built = await bundle(`const ids = ${JSON.stringify(ids)}
globalThis.out = ids.filter((id) => process.getBuiltinModule(id) === undefined)`)
    expect(built.out).toEqual([])
  }, 60_000)

  it('that names networkInterfaces and os asks the browser for the computer\'s addresses as it starts, before any call', async () => {
    const orivon = `globalThis.out = { asked: 0 }
globalThis.orivon = { app: { grants: async () => [{ capability: 'udp.bind.network' }] }, net: { localAddresses: async () => { globalThis.out.asked++; return [] } } }
`
    const app = KINDS[kind]!(`const later = () => require('node:os').networkInterfaces()`)
    const built = await run({ ...app, 'setup.mjs': PAGE + orivon }, { minify })
    expect(built.out).toEqual({ asked: 1 })
  }, 60_000)

  it('that names process.binding answers each binding the shim builds with names Node\'s has, uv and natives with all of them', async () => {
    const ids = ['uv', 'natives', 'icu', 'zlib', 'cares_wrap', 'spawn_sync', 'tty_wrap', 'buffer', 'fs']
    const built = await bundle(`globalThis.out = ${JSON.stringify(ids)}.map((id) => Object.keys(process.binding(id)))`)
    const node = (process as unknown as { binding: (id: string) => object }).binding
    const answered = built.out as string[][]
    ids.forEach((id, at) => {
      const names = Object.keys(node(id))
      expect(answered[at]!.filter((name) => !names.includes(name)), id).toEqual([])
      if (id === 'uv' || id === 'natives') expect(answered[at]!.sort(), id).toEqual(names.sort())
    })
  }, 60_000)

  it('that names dlopen holds the addon loader', async () => {
    const built = await bundle('globalThis.out = typeof process.dlopen')
    expect(held(built, 'addon/index.ts')).toBe(true)
    expect(built.out).toBe('function')
  }, 60_000)
})

describe('the words and the module kind', () => {
  it.each([
    ['a comment', "// import x from 'y'\nmodule.exports = 1\nglobalThis.out = typeof process.dlopen"],
    ['a template literal', 'const text = `\nimport nothing from "nowhere"\n`\nmodule.exports = 1\nglobalThis.out = typeof process.dlopen']
  ])('reads a CommonJS file that holds %s as CommonJS', async (_name, body) => {
    expect((await run({ 'app.js': body })).out).toBe('function')
  }, 60_000)

  it('gives an ES module that declares its own require an import', async () => {
    const built = await run({ 'app.mjs': "import { createRequire } from 'module'\nconst require = createRequire('file:///app/x.js')\nglobalThis.out = [typeof require, typeof process.dlopen]\n" })
    expect(built.out).toEqual(['function', 'function'])
  }, 60_000)

  it('adds nothing but the program\'s own name to a bundle that names none of the words', async () => {
    const root = join(dir, 'none')
    mkdirSync(root)
    writeFileSync(join(root, 'main.js'), "globalThis.out = [typeof process.binding_, 'getBuiltinModules', 'process.bindings']\n")
    const options: BuildOptions = { entryPoints: [join(root, 'main.js')], absWorkingDir: root, bundle: true, platform: 'node', write: false, logLevel: 'silent' }
    const alone = (await esbuild.build(options)).outputFiles![0]!.text
    const built = await esbuild.build({ ...options, metafile: true, plugins: [orivonShimPlugin()] })
    // Every program's entry states its name first (program-identity.ts): `process.argv[1]` is read without naming anything.
    // The other two are the empty modules `inject` gets where the program asks for no context and names no `Atomics.wait`.
    const inputs = built.metafile!.inputs
    const standIns = Object.keys(inputs).filter((input) => /^orivon-shim-no-(?:context|atomics-wait):/.test(input))
    expect(standIns.map((input) => input.slice(0, input.indexOf(':'))).sort()).toEqual(['orivon-shim-no-atomics-wait', 'orivon-shim-no-context'])
    expect(standIns.map((input) => inputs[input]!.bytes)).toEqual([0, 0])
    expect(Object.keys(inputs).filter((input) => !input.startsWith('orivon-shim-entry:') && !standIns.includes(input))).toEqual(['main.js'])
    expect(built.outputFiles![0]!.text.endsWith(alone)).toBe(true)
  })

  it('under shared modules adds only the context carrier and the recorder of listeners, which runs as the app does', async () => {
    const root = join(dir, 'shared')
    mkdirSync(root)
    writeFileSync(join(root, 'main.js'), 'process.getBuiltinModule; process.dlopen; process.loadEnvFile; process.binding("uv"); getEventListeners\n')
    const built = await esbuild.build({ entryPoints: [join(root, 'main.js')], absWorkingDir: root, bundle: true, platform: 'node', write: false, metafile: true, logLevel: 'silent', plugins: [orivonShimPlugin({ modules: 'shared' })] })
    // Shared modules carry the async context unasked (`asyncContext`); the `Atomics.wait` module is the empty stand-in.
    const shim = Object.entries(built.metafile.inputs).filter(([input]) => input.includes('src/shim/'))
    expect(shim.map(([input]) => input.slice(input.indexOf('src/shim/'))).sort()).toEqual(['src/shim/async-context/carrier.ts', 'src/shim/polyfills/event-target-listeners.ts'])
    expect(Object.entries(built.metafile.inputs).filter(([input]) => input.startsWith('orivon-shim-no-atomics-wait:')).map(([, { bytes }]) => bytes)).toEqual([0])
  })

  it('holds node:sqlite for getBuiltinModule only where the file names it', async () => {
    const without = await run({ 'app.mjs': "globalThis.out = process.getBuiltinModule('node:sqlite') === undefined\n" })
    expect(without.out).toBe(false)
  }, 60_000)
})

describe('a file that installs the globals itself', () => {
  // As `page.mjs` without its `setup.mjs`: what installs `process` is the app file's own first import or require.
  const entry = async (files: Record<string, string>): Promise<unknown> => (await run({ ...files, 'setup.mjs': '' })).out
  const uses = ['getBuiltinModule', 'binding', 'dlopen', 'loadEnvFile']
  const probe = `globalThis.out = ${JSON.stringify(uses)}.map((name) => typeof process[name]).concat(typeof process.binding)`
  const all = [...uses.map(() => 'function'), 'function']
  const install = `import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } from ${JSON.stringify(GLOBALS)}
const give = () => installGlobals({ node: NODE_IDENTITY, root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR }, globalThis)
`
  const named = `${probe}\nprocess.getBuiltinModule; process.dlopen; process.loadEnvFile\n`

  it('by an import, in an ES module', async () => {
    await expect(entry({ 'app.mjs': `import './early.mjs'\n${named}`, 'early.mjs': PAGE })).resolves.toEqual(all)
  }, 60_000)

  it.each(['js', 'cts'])('by a require, in a CommonJS .%s file', async (extension) => {
    await expect(entry({ [`app.${extension}`]: `'use strict'\nrequire('./early.mjs')\nmodule.exports = 1\n${named}`, 'early.mjs': PAGE })).resolves.toEqual(all)
  }, 60_000)

  it.each(['app.mjs', 'app.js'])('by a call after it has loaded the installer (%s)', async (name) => {
    const load = name.endsWith('mjs') ? "import { give } from './install.mjs'" : "const { give } = require('./install.mjs')"
    await expect(entry({ [name]: `${load}\ngive()\n${named}`, 'install.mjs': `${install}export { give }\n` })).resolves.toEqual(all)
  }, 60_000)

  it('with a hoisted function that names the word', async () => {
    await expect(entry({ 'app.js': "require('./early.mjs')\nglobalThis.out = use()\nfunction use () { return typeof process.dlopen }\n", 'early.mjs': PAGE })).resolves.toBe('function')
  }, 60_000)
})

describe('a file with a require of its own', () => {
  it.each([
    ['a var', "var require = globalThis.outerRequire || function (name) { return { asked: name } }\nglobalThis.out = [typeof process.binding, require('x'), this === module.exports]\nmodule.exports = 1"],
    ['a function declared below', "globalThis.out = [typeof process.binding, require('x'), this === module.exports]\nfunction require (name) { return { asked: name } }"],
    ['a var in a block', "if (true) { var require = (name) => ({ asked: name }) }\nglobalThis.out = [typeof process.binding, require('x'), this === module.exports]\nif (!require) return"]
  ])('(%s) keeps it, and the feature still loads', async (_name, body) => {
    await expect(run({ 'app.js': body }).then((built) => built.out)).resolves.toEqual(['function', { asked: 'x' }, true])
  }, 60_000)
})

describe('getBuiltinModule', () => {
  it('evaluates a module only when it is asked for, as Node loads it', async () => {
    const built = await run({ 'app.mjs': "const get = process.getBuiltinModule\nprocess.setUncaughtExceptionCaptureCallback(() => {})\nprocess.setUncaughtExceptionCaptureCallback(null)\nconst first = get('domain')\nglobalThis.out = [typeof first.create, get('domain') === first]\n" })
    expect(built.out).toEqual(['function', true])
  }, 60_000)

  it('answers a library that tests for it before it uses it', async () => {
    const built = await run({ 'app.js': "const fs = globalThis.process?.getBuiltinModule?.('fs')\nglobalThis.out = typeof fs?.readFileSync\n" })
    expect(built.out).toBe('function')
  }, 60_000)
})

describe('process.binding', () => {
  const probe = `const b = (id) => process.binding(id)
const uv = b('uv'), cares = b('cares_wrap')
let refusal
try { b('tcp_wrap') } catch (error) { refusal = error.message }
globalThis.out = {
  uv: [Object.keys(uv), uv.errname(-2), uv.UV_EOF],
  natives: Object.keys(b('natives')),
  icu: [b('icu').getStringWidth('a中'), b('icu').icuErrName(1)],
  zlib: [b('zlib').crc32('hello', 0), b('zlib').ZLIB_VERSION],
  cares: ['::FFFF:192.168.0.1', '::1.2.3.4', '1:0:0:2:0:0:0:3', 'fe80::1%eth0', '[::1]', '01.2.3.4', '2001:DB8:0:0:0:0:0:1', '1.2.3.4'].map((ip) => cares.canonicalizeIP(ip) ?? null)
    .concat([cares.strerror(1), cares.AI_ADDRCONFIG]),
  buffer: [b('buffer').kStringMaxLength, b('buffer').utf8Slice.call(Buffer.from('héllo'), 1, 3), b('buffer').byteLengthUtf8('héllo')],
  refusal
}
`

  // The names and numbers of a binding are the system's: the shim's are Linux's.
  it.skipIf(process.platform === 'win32')('answers as Node does where it builds a binding, and refuses a handle as Node refuses a name it lacks', async () => {
    const built = await run({ 'app.mjs': probe })
    const node = spawnSync(process.execPath, ['--no-warnings', '-e', `${probe.replace("b('tcp_wrap')", "b('nope')")};console.log(JSON.stringify(globalThis.out))`], { encoding: 'utf8' })
    const expected = JSON.parse(node.stdout) as Record<string, unknown> & { cares: unknown[] }
    // AI_ADDRCONFIG, the last of these, is a number of the system's: the shim's is Linux's.
    const cares = process.platform === 'linux' ? expected.cares : [...expected.cares.slice(0, -1), 32]
    expect(built.out).toEqual({ ...expected, cares, refusal: 'No such module: tcp_wrap' })
  }, 60_000)

  it('gives its fs binding the path calls, synchronous only', async () => {
    const built = await run({ 'app.mjs': "const fs = process.binding('fs')\nlet refused\ntry { fs.unlink('/x', {}) } catch (error) { refused = error.message }\nglobalThis.out = [typeof fs.existsSync, refused]\n" })
    expect(built.out).toEqual(['function', "process.binding('fs').unlink answers only its synchronous form"])
  }, 60_000)
})

/** What Node says of listeners added, removed, run and aborted, as one value: it runs under Node and, bundled, in the shim. */
const LISTENERS = `const show = (list) => list.map((each) => typeof each === 'function' ? (each.name || 'anon') + (each.handler ? '+' + each.handler.name : '') : Object.keys(each).join())
const out = []
const g = getEventListeners
const t = new EventTarget(); const a = function a () {}; const o = { handleEvent () {} }
t.addEventListener('x', a); t.addEventListener('x', a); t.addEventListener('x', a, true); t.addEventListener('x', o); t.addEventListener('x', null)
out.push(show(g(t, 'x')), g(t, 'x')[2] === o)
t.removeEventListener('x', a); out.push(show(g(t, 'x')))
t.addEventListener('y', a, { once: true }); t.addEventListener('y', o, { once: true }); t.dispatchEvent(new Event('y')); out.push(g(t, 'y').length)
const c = new AbortController(); t.addEventListener('z', a, { signal: c.signal }); t.addEventListener('z', a, { signal: c.signal })
out.push(g(t, 'z').length, g(c.signal, 'abort').length); c.abort(); out.push(g(t, 'z').length, g(c.signal, 'abort').length)
t.addEventListener('w', a, { signal: c.signal }); out.push(g(t, 'w').length)
const c2 = new AbortController(); const any = AbortSignal.any([c2.signal]); out.push(g(c2.signal, 'abort').length, g(any, 'abort').length)
const c3 = new AbortController(); c3.signal.addEventListener('abort', a); function h () {}
c3.signal.onabort = h; out.push(show(g(c3.signal, 'abort')))
const c4 = new AbortController(); c4.signal.onabort = h; c4.signal.addEventListener('abort', a); out.push(show(g(c4.signal, 'abort')))
c4.signal.onabort = null; out.push(show(g(c4.signal, 'abort')))
t.addEventListener(1, a); out.push(g(t, '1').length, g(t, 1).length, g(t, 'none').length, g(t, 'x') !== g(t, 'x'))
const fired = []
t.addEventListener('k', function () { fired.push(this === t, g(t, 'k').length) }, { once: true }); t.dispatchEvent(new Event('k'))
const late = { handleEvent () { fired.push('early') } }; t.addEventListener('m', late, { once: true }); late.handleEvent = function () { fired.push(this === late) }; t.dispatchEvent(new Event('m'))
t.addEventListener('d', o, true); t.removeEventListener('d', o); out.push(g(t, 'd').length); t.removeEventListener('d', o, { capture: true }); out.push(g(t, 'd').length)
const aborted = new AbortController(); aborted.abort(); t.addEventListener('b', a, { signal: aborted.signal }); out.push(g(t, 'b').length)
globalThis.out = [out, fired]
`

describe('events.getEventListeners on a platform EventTarget', () => {
  it.each([false, true])('lists what Node lists (minified: %s)', async (minify) => {
    const node = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', `import { getEventListeners } from 'events'\n${LISTENERS}console.log(JSON.stringify(globalThis.out))`], { encoding: 'utf8' })
    const built = await run({ 'app.mjs': `import { getEventListeners } from 'events'\n${LISTENERS}` }, { minify, keepNames: true })
    expect(built.out).toEqual(JSON.parse(node.stdout))
  }, 60_000)
})

describe('EventEmitter.defaultMaxListeners', () => {
  it('is what process.getMaxListeners answers until the process is given its own', async () => {
    const built = await run({ 'app.mjs': "import { EventEmitter } from 'events'\nconst before = process.getMaxListeners()\nEventEmitter.defaultMaxListeners = 3\nconst after = process.getMaxListeners()\nprocess.setMaxListeners(7)\nglobalThis.out = [before, after, process.getMaxListeners(), process._maxListeners]\n" })
    expect(built.out).toEqual([10, 3, 7, 7])
  }, 60_000)
})
