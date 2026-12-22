// What the plugin does with an app: when it rewrites, what it leaves alone, which files it reads, and that the
// shim's own callbacks do not hand one request's store to the next.

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { carryContext } from '../../bundler/esbuild-plugin.js'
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

  it('keeps a function whose block would declare a name twice, and the build', async () => {
    const dir = app({ 'entry.js': `${STORE.replace("import { AsyncLocalStorage } from 'async_hooks'", "const { AsyncLocalStorage } = require('async_hooks')")}async function clash () { var a; await 0; function a () {} return typeof a }
als.run('S', () => clash()).then((v) => console.log(JSON.stringify(v)))
` })
    await bundle(dir, 'entry.js')
    expect(run(join(dir, 'out.mjs'))).toBe('function')
  }, 60_000)

  it('maps a rewritten line back to the original columns', async () => {
    const source = `${STORE}export async function first (probe) {\n  const one = await probe(1); const two = await probe(await probe(one))\n  return two\n}\n`
    const dir = app({ 'entry.mjs': source })
    await bundle(dir, 'entry.mjs', { sourcemap: 'external', format: 'esm' })
    const map = JSON.parse(readFileSync(join(dir, 'out.mjs.map'), 'utf8')) as { sources: string[], sourcesContent: string[] }
    expect(map.sourcesContent[map.sources.findIndex((name) => name.endsWith('entry.mjs'))]).toBe(source)
    const lines = output(dir).split('\n')
    const line = lines.findIndex((text) => text.includes('const two')) + 1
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
    const { orivonShimPlugin } = await import('../../bundler/esbuild-plugin.js')
    const missed = await bundle(dir, 'entry.mjs', { plugins: [other(false), orivonShimPlugin()] })
    expect(missed.warnings.map((warning) => warning.text).join()).toContain('late.js')
    expect(run(join(dir, 'out.mjs'))).toBeNull()
    const carried = await bundle(dir, 'entry.mjs', { plugins: [other(true), orivonShimPlugin()] })
    expect(carried.warnings).toEqual([])
    expect(run(join(dir, 'out.mjs'))).toBe('S')
  }, 90_000)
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
    const { orivonShimPlugin } = await import('../../bundler/esbuild-plugin.js')
    await bundle(dir, 'http-app.mjs', { platform: 'node', plugins: [orivonShimPlugin()] })
    const child = spawnSync(process.execPath, [fixture('fake-net.mjs'), join(dir, 'out.mjs')], { encoding: 'utf8', timeout: 90_000 })
    expect(child.stderr).toBe('')
    // The same file over Node's own http: its 'end' listener sees no store, so the last case is right 0 times in both.
    const node = spawnSync(process.execPath, [join(dir, 'http-app.mjs')], { encoding: 'utf8', timeout: 90_000 })
    expect(JSON.parse(child.stdout)).toEqual(JSON.parse(node.stdout))
  }, 120_000)
})
