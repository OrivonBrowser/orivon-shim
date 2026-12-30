// A `fork` of a file the build can read is bundled for a child and found under the path the program computes.

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { createContext, runInContext } from 'node:vm'
import * as esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bundleRequire } from '../../polyfills/bundle-require.js'
import { forkTargets } from '../child-modules.js'
import { orivonShimPlugin, type ShimPluginOptions } from '../esbuild-plugin.js'

let root: string
function file (path: string, text: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), text)
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-child-modules-')))
  file('src/workers/literal.js', "process.send('literal')\n")
  file('src/workers/joined.ts', "process.send('joined' as string)\n")
  file('src/workers/resolved.js', "process.send('resolved')\n")
  file('src/workers/url.mjs', "process.send('url')\n")
  file('src/workers/late.js', "process.send('late')\n")
  file('src/workers/listens.js', "process.on('SIGTERM', () => {})\n")
  file('src/plain.js', "import { fork } from 'node:child_process'\nexport const start = () => fork('src/workers/listens.js')\n")
  file('node_modules/checker/index.js', [
    "var path = require('path')",
    "var { execFile, spawn } = require('child_process')",
    "var script = path.join(__dirname, 'check.js')",
    "exports.paths = [__dirname, __filename]",
    "exports.check = (config) => [spawn(process.execPath, [path.join(__dirname, 'spawned.js'), 'x']), execFile(config.execPath, [script])]"
  ].join('\n'))
  file('node_modules/checker/check.js', "process.stdout.write('checked')\n")
  file('node_modules/checker/spawned.js', "process.stdout.write('spawned')\n")
  file('src/uses-checker.js', "import checker from 'checker'\nexport default checker\n")
  file('src/main.js', [
    "import { fork } from 'node:child_process'",
    "import path from 'node:path'",
    "const viaConstant = path.join(__dirname, 'workers', 'joined.js')",
    "export const start = (name) => [fork('src/workers/literal.js'), fork(viaConstant), fork(require.resolve('./workers/resolved')), fork(new URL('./workers/url.mjs', import.meta.url)), fork(name)]"
  ].join('\n'))
})

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

async function built (options: ShimPluginOptions = {}): Promise<{ main: string, names: string[] }> {
  const children: Array<{ name: string, path: string }> = []
  const result = await esbuild.build({
    entryPoints: ['src/main.js'], absWorkingDir: root, outdir: 'out', bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ ...options, children })]
  })
  return { main: result.outputFiles[0]?.text ?? '', names: children.map((child) => child.name).sort() }
}

describe('fork of a file the build can read', () => {
  it('bundles each and leaves where it is served under the path the program computes', async () => {
    const { main, names } = await built()
    expect(names).toEqual(['literal', 'joined', 'resolved', 'url'].map((name) => `orivon-child/src/workers/${name}.mjs`).sort())
    for (const name of ['literal.js', 'joined.js', 'url.mjs']) expect(main).toContain(`/orivon/app/src/workers/${name}`)
    expect(main).toContain('fork("/orivon/app/src/workers/resolved")')
    expect(main).toContain('./orivon-child/src/workers/joined.mjs')
  })

  it('bundles what the forks option names, for a path made as the program runs', async () => {
    expect((await built({ forks: ['src/workers/late.js'] })).names).toContain('orivon-child/src/workers/late.mjs')
  })

  it('takes a file of a package in the forks option, as require finds it', async () => {
    expect((await built({ forks: ['checker/spawned.js'] })).names).toContain('orivon-child/node_modules/checker/spawned.mjs')
  })

  it('builds no child where the build makes its own', async () => {
    expect((await built({ forks: false })).names).toEqual([])
  })
})

describe('a child bundle that imports nothing', () => {
  it('tells its parent which signals it listens for, in a child host whose runtime does not', async () => {
    const result = await esbuild.build({ entryPoints: ['src/plain.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    const child = result.outputFiles.find((output) => output.path.endsWith('listens.mjs'))?.text ?? ''
    // What such a runtime gives a forked child: a process with a channel, and the mark of a fork.
    const sent: unknown[] = []
    const process = Object.assign(new EventEmitter(), { connected: true, send: (message: unknown) => { sent.push(message) } })
    const scope = createContext({ process })
    runInContext('globalThis[Symbol.for("orivon.worker.fork-liveness")] = {}', scope)
    runInContext(child.replaceAll('import.meta', '({ url: "https://app.test/child.mjs" })'), scope)
    expect(sent).toEqual([{ cmd: 'NODE_ORIVON_SIGNALS', signal: 'SIGTERM', listening: true }])
  })
})

describe('a script a program runs with node', () => {
  it('is bundled, and __dirname is the folder of the file that reads it', async () => {
    const children: Array<{ name: string, path: string }> = []
    const result = await esbuild.build({ entryPoints: ['src/uses-checker.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'iife', globalName: 'BUILT', write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ children })] })
    expect(children.map((child) => child.name).sort()).toEqual(['check', 'spawned'].map((name) => `orivon-child/node_modules/checker/${name}.mjs`))
    const main = result.outputFiles[0]?.text ?? ''
    expect(main).toContain('"/orivon/app/node_modules/checker/index.js"')
    expect(main).toContain('"/orivon/app/node_modules/checker"')
  })
})

describe('the script of a pool package', () => {
  beforeAll(() => {
    file('node_modules/pool/package.json', '{ "name": "pool", "main": "index.js" }\n')
    file('node_modules/pool/index.js', [
      "const path_1 = require('path')",
      "const { Worker } = require('worker_threads')",
      "exports.start = (options) => new Worker((0, path_1.resolve)(__dirname, 'entry.js'), options)",
      "exports.url = () => require.resolve('./other')"
    ].join('\n'))
    file('node_modules/pool/entry.js', "exports.load = (name) => require(name)\n")
    file('node_modules/pool/other.js', "module.exports = 'other'\n")
    file('src/task.js', 'module.exports = (n) => n + 1\n')
    file('src/uses-pool.js', "const pool = require('pool')\npool.start({ workerData: require.resolve('./task.js') })\n")
  })

  it('is bundled beside the output, holding the scripts the program names', async () => {
    const children: Array<{ name: string, path: string }> = []
    const result = await esbuild.build({ entryPoints: ['src/uses-pool.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ children })] })
    expect(children.map((child) => child.name).sort()).toEqual(['node_modules/pool/entry', 'node_modules/pool/other', 'src/task'].map((name) => `orivon-child/${name}.mjs`))
    const entry = result.outputFiles.find((output) => output.path.endsWith('entry.mjs'))?.text ?? ''
    expect(entry).toMatch(/hold\d*\("\/orivon\/app\/src\/task\.js"/)
    // The package's file stays CommonJS: an ES module would have no `exports`.
    expect(result.outputFiles.find((output) => output.path.endsWith('uses-pool.js'))?.text).toContain('exports.start =')
  })
})

describe('the target of a logging transport', () => {
  beforeAll(() => {
    file('node_modules/pino/package.json', '{ "name": "pino", "main": "index.js" }\n')
    file('node_modules/pino/file.js', 'module.exports = 1\n')
    file('node_modules/pino/index.js', [
      "const { Worker } = require('worker_threads')",
      "const { join } = require('path')",
      "exports.transport = (options) => new Worker(join(__dirname, 'worker.js'), { workerData: options })",
      "exports.many = () => join(__dirname, 'multi.js')"
    ].join('\n'))
    file('node_modules/pino/multi.js', 'module.exports = "many"\n')
    file('node_modules/pino/worker.js', 'module.exports = (name) => require(name)\n')
    file('node_modules/pretty/index.js', 'module.exports = "pretty"\n')
    file('src/own.js', 'module.exports = "own"\n')
    file('src/logs.js', [
      "const pino = require('pino')",
      "const path = require('path')",
      "const NAME = 'pretty'",
      "pino.transport({ targets: [{ target: 'pino/file' }, { target: NAME }, { target: path.join(__dirname, 'own.js') }] })"
    ].join('\n'))
  })

  it('is found by its name, through a constant, and by a path of the app, in a file that says nothing of threads', () => {
    const source = readFileSync(join(root, 'src/logs.js'), 'utf8')
    const found = forkTargets(source, join(root, 'src/logs.js'), root)
    expect(found.map((one) => one.path).sort()).toEqual(['node_modules/pino/file.js', 'node_modules/pretty/index.js', 'src/own.js'].map((path) => join(root, path)))
  })

  it('is held by the thread that loads it, though it is in a package', async () => {
    const result = await esbuild.build({ entryPoints: ['src/logs.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    const worker = result.outputFiles.find((output) => output.path.replaceAll('\\', '/').endsWith('pino/worker.mjs'))?.text ?? ''
    for (const path of ['node_modules/pino/file.js', 'node_modules/pino/multi.js', 'node_modules/pretty/index.js', 'src/own.js']) expect(worker).toContain(`("/orivon/app/${path}"`)
  })
})

describe('a transport target written in another readable form', () => {
  const paths = (lines: string[]): string[] => forkTargets(["const pino = require('pino')", ...lines].join('\n'), join(root, 'src/forms.js'), root).map((one) => one.path)
  const pretty = (): string => join(root, 'node_modules/pretty/index.js')

  beforeAll(() => {
    file('node_modules/pino/package.json', '{ "name": "pino", "main": "index.js" }\n')
    file('node_modules/pretty/index.js', 'module.exports = "pretty"\n')
  })

  it.each([
    ['shorthand', "const target = 'pretty'\npino.transport({ target, options: {} })"],
    ['shorthand in a list', "const target = 'pretty'\nconst logger = pino({ transport: { options: {}, target } })"],
    ['a quoted key', "pino.transport({ 'target': 'pretty' })"],
    ['a template with nothing in it', 'pino.transport({ target: `pretty` })'],
    ['either side of a condition', "pino.transport({ target: process.env.DEV ? 'pretty' : undefined })"]
  ])('is found: %s', (_name, text) => {
    expect(paths(text.split('\n'))).toEqual([pretty()])
  })

  it('finds both sides of a condition', () => {
    expect(paths(["pino.transport({ target: dev ? 'pretty' : 'pino/file' })"])).toHaveLength(2)
  })

  it.each([
    ['a destructuring', "const target = 'pretty'\nconst { target: other } = options\nconst { target } = options"],
    ['a parameter', "const target = 'pretty'\nconst use = ({ target }) => target"]
  ])('leaves %s as it is', (_name, text) => {
    expect(paths(text.split('\n'))).toEqual([])
  })

  it('rewrites each form so that the program still parses and names the served file', async () => {
    file('src/forms-entry.js', [
      "const pino = require('pino')",
      "const target = 'pretty'",
      "globalThis.out = [{ target, options: 1 }, { 'target': 'pretty' }, { target: `pretty` }, { target: globalThis.dev ? 'pretty' : 'pretty' }]"
    ].join('\n'))
    file('node_modules/pino/index.js', 'module.exports = 1\n')
    const result = await esbuild.build({ entryPoints: ['src/forms-entry.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    const text = result.outputFiles.find((output) => output.path.endsWith('forms-entry.js'))?.text ?? ''
    const scope: { out?: Array<{ target: string }> } = {}
    runInContext(text, createContext(Object.assign(scope, { URL, document: { currentScript: { tagName: 'SCRIPT', src: 'https://app.test/forms-entry.js' } } })))
    expect(scope.out?.map((one) => one.target)).toEqual(Array(4).fill('/orivon/app/node_modules/pretty/index.js'))
  })
})

describe('a served script asked for under the address of its caller', () => {
  it('is the script, as a package that joins it onto its own folder asks', () => {
    const scope = globalThis as unknown as Record<symbol, Map<string, string> | undefined>
    scope[Symbol.for('orivon.shim.served')] = new Map([['/orivon/app/w.js', 'https://app.test/w.mjs']])
    try {
      const { require } = bundleRequire('/orivon/app/node_modules/threads/index.js')
      expect(require.resolve('/orivon/app/node_modules/threads/dist/https:/app.test/orivon/app/w.js')).toBe('/orivon/app/w.js')
      expect(require.resolve('/orivon/app/w.js')).toBe('/orivon/app/w.js')
    } finally { delete scope[Symbol.for('orivon.shim.served')] }
  })
})

describe('a script looked up with require.resolve in a file that speaks of workers', () => {
  const source = "// no worker is started here\nconst found = require.resolve('./handler')\nglobalThis.out = [found, require(found)]\n"

  beforeAll(() => {
    file('src/lookup/handler.js', "module.exports = 'handled'\n")
    file('src/lookup/main.js', source)
  })

  it('leaves the call of a CommonJS file for the step that bundles the module', async () => {
    expect(forkTargets(source, join(root, 'src/lookup/main.js'), root).map((one) => one.span)).toEqual([undefined])
    const result = await esbuild.build({ entryPoints: ['src/lookup/main.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    const text = result.outputFiles.find((output) => output.path.endsWith('main.js'))!.text
    expect(text).toContain('"handled"')
    expect(text).toMatch(/set\("\/orivon\/app\/src\/lookup\/handler\.js"/)
  })

  it('names the file, extension and all, where an ES module is looked up', () => {
    file('src/lookup/esm.mjs', 'await 1\n')
    const written = "// worker\nexport const found = require.resolve('./esm')\n"
    const [target] = forkTargets(written, join(root, 'src/lookup/main.js'), root)
    expect(target?.span).toBeDefined()
    expect(target?.path).toBe(join(root, 'src/lookup/esm.mjs'))
  })
})

describe('the file a child is written to', () => {
  beforeAll(() => {
    file('src/pair/worker.cjs', "process.send('cjs')\n")
    file('src/pair/worker.mjs', "process.send('mjs')\n")
    file('src/pair/one.js', "process.send('one')\n")
    file('src/pair/main.js', "import { fork } from 'node:child_process'\nexport const start = () => [fork('src/pair/worker.cjs'), fork('src/pair/worker.mjs'), fork('src/pair/one'), fork('src/pair/one.js')]\n")
  })

  async function names (more: esbuild.BuildOptions = {}): Promise<{ names: string[], main: string, written: string[] }> {
    const children: Array<{ name: string, path: string }> = []
    const result = await esbuild.build({ entryPoints: ['src/pair/main.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ children })], ...more })
    return { names: children.map((child) => child.name).sort(), main: result.outputFiles!.find((output) => /main[^\\/]*\.js$/.test(output.path))!.text, written: result.outputFiles!.map((output) => output.path.replaceAll('\\', '/')) }
  }

  it('is its own where two differ only in their extension, and listed once where two paths name one file', async () => {
    const built = await names()
    expect(built.names).toEqual(['one.mjs', 'worker.cjs.mjs', 'worker.mjs.mjs'].map((name) => `orivon-child/src/pair/${name}`))
    for (const name of built.names) expect(built.main).toContain(`./${name}`)
  })

  it('is the name the page asks for, whatever pattern the build names its own files by', async () => {
    const built = await names({ entryNames: '[name]-[hash]' })
    for (const name of built.names) expect(built.written.some((path) => path.endsWith(`/${name}`))).toBe(true)
  })
})

describe('a child named by a classic script after it has first run', () => {
  it('is asked for beside the script, not beside the page', async () => {
    file('src/later/child.js', "process.send('later')\n")
    file('src/later/main.js', "const { fork } = require('child_process')\nglobalThis.load = () => require('./names.js')\n")
    file('src/later/names.js', "const { fork } = require('child_process')\nexports.start = () => fork('src/later/child.js')\n")
    const result = await esbuild.build({ entryPoints: ['src/later/main.js'], absWorkingDir: root, outfile: 'out/app.js', bundle: true, format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    const text = result.outputFiles.find((output) => output.path.endsWith('app.js'))!.text
    const document: { currentScript: unknown } = { currentScript: { tagName: 'SCRIPT', src: 'https://app.test/assets/app.js' } }
    const context = createContext({ process, Blob, File, performance, crypto: globalThis.crypto, setInterval, clearInterval, document, location: { href: 'https://app.test/', origin: 'https://app.test' }, URL, TextEncoder, TextDecoder, console, setTimeout, clearTimeout, queueMicrotask, EventTarget, Event, AbortController, AbortSignal, MessageChannel })
    runInContext('globalThis.window = globalThis; globalThis.self = globalThis; window.addEventListener = () => {}', context)
    runInContext(text, context)
    document.currentScript = null
    runInContext('load()', context)
    expect(runInContext('[...globalThis[Symbol.for("orivon.shim.served")].entries()].filter(([path]) => path.endsWith("child.js")).map(([, address]) => address)', context)).toEqual(['https://app.test/assets/orivon-child/src/later/child.mjs'])
  })
})

describe('the address a file only exports for a thread started elsewhere', () => {
  beforeAll(() => {
    file('src/threads/worker.js', "process.stdout.write('ran')\n")
    file('src/threads/url.js', "export const workerUrl = new URL('./worker.js', import.meta.url)\n")
    file('src/threads/main.js', "import { Worker } from 'node:worker_threads'\nimport { workerUrl } from './url.js'\nexport const start = () => [workerUrl.href, new Worker(workerUrl)]\n")
  })

  it('stays the page\'s own address, and is known to stand for the bundled script', async () => {
    const result = await esbuild.build({ entryPoints: ['src/threads/main.js'], absWorkingDir: root, outdir: 'out', bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ children: [] })] })
    const main = result.outputFiles[0]?.text ?? ''
    expect(main).toMatch(/new URL\("\.\/worker\.js", import\.meta\.url\)/)
    expect(main).toMatch(/\)\(new URL\("\.\/worker\.js",[^;]*\)\.href, ?new URL\("\.\/orivon-child\/src\/threads\/worker\.mjs"/)
  })
})

describe('a file that takes Node\'s Worker under another name', () => {
  it('starts its threads by that name, and leaves `new Worker` to the page', () => {
    const source = "import { Worker as Thread } from 'node:worker_threads'\nnew Thread(new URL('./thread.js', import.meta.url))\nnew Worker(new URL('./page.js', import.meta.url))\n"
    const found = forkTargets(source, join(root, 'src/main.js'), root)
    expect(found.find(({ path }) => path === join(root, 'src/thread.js'))?.as).toBe('path')
    expect(found.find(({ path }) => path === join(root, 'src/page.js'))?.span).toBeUndefined()
  })
})
