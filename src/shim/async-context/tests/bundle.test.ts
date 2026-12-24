// What the plugin does with an app: when it rewrites, what it leaves alone, which files it reads, and that the
// shim's own callbacks do not hand one request's store to the next.

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BuildOptions, Plugin } from 'esbuild'
import { carryContext, orivonShimPlugin } from '../../bundler/esbuild-plugin.js'
import type { ShimPluginOptions } from '../../bundler/esbuild-plugin.js'
import { bundle, drop, folder, run } from './support.js'
import type { Files } from './support.js'

const fixture = (name: string): string => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))

const made: string[] = []
const app = (files: Files): string => { const dir = folder(files); made.push(dir); return dir }
afterEach(() => { for (const dir of made.splice(0)) drop(dir) })

const output = (dir: string): string => readFileSync(join(dir, 'out.mjs'), 'utf8')

const STORE = `import { AsyncLocalStorage } from 'async_hooks'
const als = new AsyncLocalStorage()
`

describe('a bundle that needs no context', () => {
  it('is byte for byte what it is with the rewrite off', async () => {
    const dir = app({ 'entry.mjs': 'const f = async () => { await 0; return new Promise((r) => r(1)) }\nf().then((v) => console.log(JSON.stringify(v)))\n' })
    await bundle(dir, 'entry.mjs', {}, { asyncContext: false })
    const off = output(dir)
    await bundle(dir, 'entry.mjs')
    expect(output(dir)).toBe(off)
    await bundle(dir, 'entry.mjs', {}, { asyncContext: true })
    expect(output(dir)).toContain('$oc$')
  }, 60_000)
})

describe('which files are rewritten', () => {
  it('reads TypeScript, an enum, TSX and a package, each in its own place', async () => {
    const dir = app({
      'entry.mjs': `${STORE}import { typed } from './typed.ts'
import { numbered } from './enum.ts'
import { drawn } from './view.tsx'
als.run('S', async () => console.log(JSON.stringify([await typed(als), await numbered(als), await drawn(als)])))
`,
      'typed.ts': 'export const typed = async (als: { getStore: () => unknown }): Promise<unknown> => { await 0; return als.getStore() }\n',
      'enum.ts': 'enum Kind { One }\nexport async function numbered (als: any) { await Kind.One; return als.getStore() }\n',
      'view.tsx': 'const h = (tag: string) => tag\nexport async function drawn (als: any) { await <div />; return als.getStore() }\n',
      'tsconfig.json': '{ "compilerOptions": { "jsx": "react", "jsxFactory": "h" } }'
    })
    await bundle(dir, 'entry.mjs')
    expect(run(join(dir, 'out.mjs'))).toEqual(['S', 'S', 'S'])
  }, 60_000)

  it('builds an import() of a package that is not installed inside a try, and keeps the store past it', async () => {
    const dir = app({ 'entry.mjs': `${STORE}async function optional () { try { await import('not-installed') } catch { return als.getStore() } return 'found' }
als.run('S', () => optional()).then((v) => console.log(JSON.stringify(v)))
` })
    await bundle(dir, 'entry.mjs')
    expect(run(join(dir, 'out.mjs'))).toBe('S')
  }, 60_000)

  it('reads decorators, in TypeScript and in JavaScript, and a class keeps its name', async () => {
    const decorated = (type: string): string => `const mark = (value${type}, context${type}) => value
@mark export class Service { @mark async find (als${type}) { await 0; return [als.getStore(), new.target === undefined, Service.name] } }
`
    const dir = app({
      'entry.mjs': `${STORE}import { Service as One } from './one.ts'
import { Service as Two } from './two.js'
als.run('S', async () => console.log(JSON.stringify([await new One().find(als), await new Two().find(als)])))
`,
      'one.ts': decorated(': any'),
      'two.js': decorated('')
    })
    await bundle(dir, 'entry.mjs', { keepNames: true, minify: true })
    expect(run(join(dir, 'out.mjs'))).toEqual([['S', true, 'Service'], ['S', true, 'Service']])
  }, 60_000)

  it('reads an arrow whose body ends in a type', async () => {
    const dir = app({
      'entry.mjs': `${STORE}import { read } from './typed.ts'\nals.run('S', async () => console.log(JSON.stringify(await read(als))))\n`,
      'typed.ts': `import type { AsyncLocalStorage } from 'async_hooks'
import { Shape } from './shape.ts'
type Store = AsyncLocalStorage<string>
const one = async (als: Store) => await (async () => als.getStore())() as string
const two = async (als: Store): Promise<unknown> =>
  (await one(als))! satisfies string
export const read = async (als: Store): Promise<unknown> => { const shape: Shape = { a: 1 }; await shape; return [await one(als), await two(als), als.getStore()] as const }
`,
      'shape.ts': 'export interface Shape { a: number }\n'
    })
    await bundle(dir, 'entry.mjs')
    expect(run(join(dir, 'out.mjs'))).toEqual(['S', 'S', 'S'])
  }, 60_000)

  it('carries a function with an `await using`, its disposers among it', async () => {
    const dir = app({ 'entry.mjs': `${STORE}const seen = []
const open = (name) => ({ async [Symbol.asyncDispose] () { seen.push([name, als.getStore()]); await 0; seen.push([name, als.getStore()]) } })
const read = async (fail) => { await using a = open('a'), b = open('b'); await 0; seen.push(als.getStore()); if (fail) await Promise.reject(1); return als.getStore() }
Promise.allSettled([als.run('A', read), als.run('B', read, true)]).then((all) => { console.log(JSON.stringify([all, seen.map(String).sort()])) })
` })
    await bundle(dir, 'entry.mjs')
    expect(run(join(dir, 'out.mjs'))).toEqual(run(join(dir, 'entry.mjs')))
  }, 60_000)

  it('leaves an import() of several files one a build can read', async () => {
    const dir = app({
      'entry.mjs': `${STORE}const pick = (name) => { seen.push(als.getStore()); return name }
const seen = []
const read = async () => {
  const all = [await import(\`./part-\${pick('a')}.mjs\`), await import('./part-' + pick('b') + '.mjs'), await import(pick(1) ? './part-a.mjs' : './part-b.mjs')]
  return [all.map((one) => one.default), seen, als.getStore()]
}
als.run('S', read).then((v) => console.log(JSON.stringify(v)))
`,
      'part-a.mjs': "export default 'a'\n",
      'part-b.mjs': "export default 'b'\n"
    })
    const { warnings } = await bundle(dir, 'entry.mjs')
    expect(warnings).toEqual([])
    drop(join(dir, 'part-a.mjs'))
    expect(run(join(dir, 'out.mjs'))).toEqual([['a', 'b', 'a'], ['S', 'S', 'S'], 'S'])
  }, 60_000)

  it('keeps a function whose block would declare a name twice, and the build', async () => {
    const dir = app({ 'entry.js': `${STORE.replace("import { AsyncLocalStorage } from 'async_hooks'", "const { AsyncLocalStorage } = require('async_hooks')")}async function clash () { var a; await 0; function a () {} return typeof a }
als.run('S', () => clash()).then((v) => console.log(JSON.stringify(v)))
` })
    await bundle(dir, 'entry.js')
    expect(run(join(dir, 'out.mjs'))).toBe('function')
  }, 60_000)

  it.each([['entry.mjs', ''], ['entry.ts', ': any']])('maps a rewritten line back to the original columns, %s', async (entry, type) => {
    const source = `${STORE}export async function first (probe${type}) {\n  const one = await probe(1); const two = await probe(await probe(one))\n  return two\n}\n`
    const dir = app({ [entry]: source })
    await bundle(dir, entry, { sourcemap: 'external', format: 'esm' })
    const map = JSON.parse(readFileSync(join(dir, 'out.mjs.map'), 'utf8')) as { sources: string[], sourcesContent: string[] }
    expect(map.sourcesContent[map.sources.findIndex((name) => name.endsWith(entry))]).toBe(source)
    const lines = output(dir).split('\n')
    // The app's own line: a module of the shim may declare a `const two` of its own.
    const line = lines.findIndex((text) => text.includes('const two') && text.includes('probe')) + 1
    const column = lines[line - 1]!.indexOf('const two')
    const script = `const { SourceMap } = require('node:module'); const m = new SourceMap(JSON.parse(require('node:fs').readFileSync(${JSON.stringify(join(dir, 'out.mjs.map'))}, 'utf8'))); console.log(JSON.stringify(m.findEntry(${line - 1}, ${column})))`
    const found = JSON.parse(spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' }).stdout) as { originalLine: number, originalColumn: number }
    expect(source.split('\n')[found.originalLine]!.slice(found.originalColumn)).toMatch(/^const two/)
  }, 60_000)

  it('names a file another plugin loaded, and carryContext is that step for it', async () => {
    const dir = app({ 'entry.mjs': `${STORE}import { late } from './late.js'\nals.run('S', () => late(als)).then((v) => console.log(JSON.stringify(v ?? null)))\n`, 'late.js': 'export const late = async (als) => { await 0; return als.getStore() }\n' })
    const other = (rewrite: boolean): { name: string, setup: (build: any) => void } => ({
      name: 'other',
      setup (build) {
        build.onLoad({ filter: /late\.js$/ }, ({ path }: { path: string }) => ({ contents: rewrite ? carryContext(readFileSync(path, 'utf8'), path) : readFileSync(path, 'utf8'), loader: 'js' }))
      }
    })
    const missed = await bundle(dir, 'entry.mjs', { plugins: [other(false), orivonShimPlugin()] })
    expect(missed.warnings.map((warning) => warning.text).join()).toContain('late.js')
    expect(run(join(dir, 'out.mjs'))).toBeNull()
    const carried = await bundle(dir, 'entry.mjs', { plugins: [other(true), orivonShimPlugin()] })
    expect(carried.warnings).toEqual([])
    expect(run(join(dir, 'out.mjs'))).toBe('S')
  }, 90_000)
})

describe('what the build tells a person', () => {
  const printed = async (dir: string, entry: string, options: BuildOptions, shim: ShimPluginOptions = {}): Promise<{ lines: string[], warnings: string[] }> => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { warnings } = await bundle(dir, entry, options, shim)
      return { lines: warn.mock.calls.map(([line]) => String(line)), warnings: warnings.map(({ text }) => text) }
    } finally {
      warn.mockRestore()
    }
  }

  it('names a function left as it was written, where a build prints its warnings', async () => {
    const dir = app({
      'entry.mjs': `${STORE}import './clash.js'\nals.run('S', async () => { await 0 })\n`,
      'clash.js': 'exports.a = 1\n\nexports.f = async function (a) { await 0; function a () {} return a }\n'
    })
    const loud = await printed(dir, 'entry.mjs', { logLevel: 'warning' })
    expect(loud.warnings).toEqual([expect.stringContaining('clash.js (line 3 declares a function whose name')])
    expect(loud.lines.join()).toContain('clash.js (line 3')
    const silent = await printed(dir, 'entry.mjs', { logLevel: 'silent' })
    expect(silent.lines).toEqual([])
    expect(silent.warnings).toHaveLength(1)
    expect((await printed(dir, 'entry.mjs', { logLevel: 'warning' }, { asyncContext: false })).lines).toEqual([])
  }, 60_000)

  it('leaves a build that bundles nothing as it is, and says that the store is lost there', async () => {
    const dir = app({ 'entry.mjs': `${STORE}als.run('S', async () => { await 0; console.log(JSON.stringify(als.getStore() === 'S')) })\n` })
    const { lines } = await printed(dir, 'entry.mjs', { bundle: false, logLevel: 'warning' })
    expect(lines.join()).toContain('bundle: true')
    expect(output(dir)).not.toContain('$oc$')
    expect(run(join(dir, 'out.mjs'))).toBe(true)
  }, 60_000)

  it('names a file carryContext cannot read', async () => {
    const dir = app({ 'entry.mjs': `${STORE}import './odd.js'\nals.run('S', async () => { await 0 })\n`, 'odd.js': 'const mark = (v) => v\n@mark class A { async a () { await 0 } }\nnew A().a()\n' })
    const text = readFileSync(join(dir, 'odd.js'), 'utf8')
    expect(carryContext(text, join(dir, 'odd.js'))).toBe(text)
    const other: Plugin = { name: 'other', setup (build) { build.onLoad({ filter: /odd\.js$/ }, ({ path }) => ({ contents: carryContext(readFileSync(path, 'utf8'), path), loader: 'js' })) } }
    const { warnings } = await bundle(dir, 'entry.mjs', { plugins: [other, orivonShimPlugin()] })
    expect(warnings.map((warning) => warning.text).join()).toContain('odd.js')
  }, 60_000)
})

describe('a storage disabled inside a nested run', () => {
  it('stays disabled after the inner run returns, as in Node', async () => {
    const entry = `const { AsyncLocalStorage } = require('async_hooks')
const one = new AsyncLocalStorage(), two = new AsyncLocalStorage()
const seen = []
one.run(1, () => { two.run(2, () => { one.disable() }); seen.push(one.getStore() ?? null, two.getStore() ?? null) })
seen.push(one.getStore() ?? null)
console.log(JSON.stringify(seen))
`
    const dir = app({ 'entry.js': entry })
    await bundle(dir, 'entry.js')
    expect(run(join(dir, 'out.mjs'))).toEqual(run(join(dir, 'entry.js')))
  }, 60_000)
})

describe('the ids of an await while a hook is enabled', () => {
  it('are its own after it resumes, and the caller\'s are untouched', async () => {
    const dir = app({ 'entry.mjs': `import { createHook, executionAsyncId } from 'async_hooks'
createHook({ init () {} }).enable()
const f = async () => { const before = executionAsyncId(); await 0; return [before, executionAsyncId() !== before] }
f().then((v) => { console.log(JSON.stringify(v)); process.exit(0) })
` })
    await bundle(dir, 'entry.mjs')
    const node = app({ 'entry.mjs': readFileSync(join(dir, 'entry.mjs'), 'utf8') })
    expect((run(join(dir, 'out.mjs')) as unknown[])[1]).toBe((run(join(node, 'entry.mjs')) as unknown[])[1])
  }, 60_000)
})

describe('the shim\'s own server over keep-alive', () => {
  it('enters no request with another\'s store, and keeps each request\'s own', async () => {
    const dir = app({ 'package.json': '{ "type": "module" }', 'http-app.mjs': readFileSync(fixture('http-app.mjs'), 'utf8') })
    await bundle(dir, 'http-app.mjs', { platform: 'node', plugins: [orivonShimPlugin()] })
    const child = spawnSync(process.execPath, [fixture('fake-net.mjs'), join(dir, 'out.mjs')], { encoding: 'utf8', timeout: 90_000 })
    expect(child.stderr).toBe('')
    // The same file over Node's own http: its 'end' listener sees no store, so the last case is right 0 times in both.
    const node = spawnSync(process.execPath, [join(dir, 'http-app.mjs')], { encoding: 'utf8', timeout: 90_000 })
    expect(JSON.parse(child.stdout)).toEqual(JSON.parse(node.stdout))
  }, 120_000)
})
