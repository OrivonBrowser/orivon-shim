// The plugin asks esbuild where a name goes once for each thing the answer depends on, and the bundle is the same text as
// when it asks every time. A plugin placed after this one makes it ask every time (resolve-cache.ts), so that build is the
// one compared with: it needs no recorded hash, which every change to the shim or to esbuild would make stale.

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, context } from 'esbuild'
import type { BuildOptions, Plugin } from 'esbuild'
import { afterAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const roots: string[] = []
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }) })

function tree (files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'resolve-cache-'))
  roots.push(root)
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), source)
  }
  return root
}

const PACKAGES = 300
const DEPENDENCIES = 10
const name = (n: number): string => `pkg-${n}`
const others = (n: number): number[] => Array.from({ length: DEPENDENCIES }, (_, k) => (n + k * 7 + 1) % PACKAGES)
const home = (n: number): string => `node_modules/.pnpm/${name(n)}@1.0.0/node_modules/${name(n)}`
const list = (count: number, each: (k: number) => string): string => Array.from({ length: count }, (_, k) => each(k)).join(', ')

/** A fourth each: CommonJS, ES modules, both without a `node` condition, and both with one. */
function monorepo (): string {
  const files: Record<string, string> = {}
  const cjs = (n: number): string => `${others(n).map((each, k) => `const d${k} = require('${name(each)}')`).join('\n')}\nexports.own = ${n}\nexports.all = [${list(DEPENDENCIES, (k) => `d${k}`)}]\n`
  const esm = (n: number): string => `${others(n).map((each, k) => `import * as d${k} from '${name(each)}'`).join('\n')}\nexport const own = ${n}\nexport const all = [${list(DEPENDENCIES, (k) => `d${k}`)}]\n`
  for (let n = 0; n < PACKAGES; n++) {
    const shapes: Array<[Record<string, unknown>, Record<string, string>]> = [
      [{ main: 'index.js' }, { 'index.js': cjs(n) }],
      [{ type: 'module', main: 'index.js' }, { 'index.js': esm(n) }],
      [{ exports: { import: './index.mjs', require: './index.cjs' } }, { 'index.mjs': esm(n), 'index.cjs': cjs(n) }],
      [{ exports: { node: './index.cjs', default: './index.mjs' } }, { 'index.mjs': esm(n), 'index.cjs': cjs(n) }]
    ]
    const [fields, sources] = shapes[n % 4] as [Record<string, unknown>, Record<string, string>]
    files[`${home(n)}/package.json`] = JSON.stringify({ name: name(n), version: '1.0.0', ...fields })
    for (const [file, source] of Object.entries(sources)) files[`${home(n)}/${file}`] = source
  }
  files['app/package.json'] = '{ "name": "app" }'
  files['app/tsconfig.json'] = '{ "compilerOptions": { "paths": { "~/*": ["./*"] } } } // the app\'s own'
  const imports = Array.from({ length: PACKAGES }, (_, n) => n % 2 === 0 ? `import * as p${n} from '${name(n)}'` : `const p${n} = require('${name(n)}')`)
  files['app/main.js'] = `${imports.join('\n')}\nconsole.log([${list(PACKAGES, (n) => `p${n}`)}].length)\n`
  const root = tree(files)
  const link = (from: string, to: string): void => {
    mkdirSync(join(root, from, '..'), { recursive: true })
    symlinkSync(join(root, to), join(root, from), 'junction')
  }
  for (let n = 0; n < PACKAGES; n++) {
    link(`app/node_modules/${name(n)}`, home(n))
    for (const each of others(n)) link(`node_modules/.pnpm/${name(n)}@1.0.0/node_modules/${name(each)}`, home(each))
  }
  return root
}

const LAST: Plugin = { name: 'after-the-shim', setup () {} }

async function bundle (root: string, every: boolean, options: BuildOptions = {}, shimOptions: Parameters<typeof orivonShimPlugin>[0] = {}): Promise<{ text: string, asked: number, milliseconds: number }> {
  let asked = 0
  const shim = orivonShimPlugin(shimOptions)
  const counted: Plugin = {
    name: shim.name,
    setup: async (given) => { await shim.setup({ ...given, resolve: async (path, how) => { asked++; return await given.resolve(path, how) } }) }
  }
  const started = performance.now()
  const built = await build({ absWorkingDir: root, entryPoints: ['app/main.js'], bundle: true, platform: 'browser', format: 'esm', write: false, logLevel: 'silent', ...options, plugins: every ? [counted, LAST] : [counted] })
  return { text: built.outputFiles?.[0]?.text ?? '', asked, milliseconds: Math.round(performance.now() - started) }
}

describe('what the plugin asks esbuild', () => {
  it('asks about a package once, and builds the same text as when asked every time', async () => {
    const root = monorepo()
    const every = await bundle(root, true)
    const once = await bundle(root, false)
    console.log(`build.resolve: ${every.asked} calls, ${every.milliseconds} ms asked every time; ${once.asked} calls, ${once.milliseconds} ms asked once`)
    expect(once.text).toBe(every.text)
    expect(once.text).toContain('?default.mjs')
    // The walk that looks for waits follows each of the 300 names once as an `import` and once as a `require` (600).
    // Beside it a wrapper is asked about once for each package whose files could need one: three quarters have a file
    // that is an ES module (225), a quarter a `node` condition (75). A few are the app's and the shim's own.
    expect(once.asked).toBeLessThan(1000)
    expect(every.asked).toBeGreaterThan(3000)
  }, 120_000)

  it('asks esbuild wherever something else may send a name elsewhere', async () => {
    const dual = (name: string): Record<string, string> => ({
      [`node_modules/${name}/package.json`]: JSON.stringify({ name, exports: { node: './node.cjs', default: './page.mjs' } }),
      [`node_modules/${name}/node.cjs`]: 'module.exports = { node: true }\n',
      [`node_modules/${name}/page.mjs`]: `export const from = '${name}'\n`
    })
    const plain = (name: string): Record<string, string> => ({
      [`node_modules/${name}/package.json`]: JSON.stringify({ name }),
      [`node_modules/${name}/index.js`]: 'module.exports = 1\n'
    })
    const root = tree({
      ...dual('wrapped'), ...plain('by-paths'), ...plain('by-base'), ...plain('by-alias'), ...plain('by-browser'),
      'app/package.json': JSON.stringify({ name: 'app', browser: { 'by-browser': 'wrapped' } }),
      'app/tsconfig.json': '{ "extends": "./base", }',
      'app/base.json': '{ "compilerOptions": { "baseUrl": "src", /* c */ "paths": { "by-paths": ["../../node_modules/wrapped/page.mjs"] } } }',
      'app/src/by-base.mjs': 'export const from = "base"\n',
      'app/main.js': "import a from 'by-paths'\nimport b from 'by-base'\nimport c from 'by-alias'\nimport d from 'by-browser'\nconsole.log(a, b, c, d)\n"
    })
    const options = { alias: { 'by-alias': 'wrapped' } }
    const every = await bundle(root, true, options)
    const once = await bundle(root, false, options)
    expect(once.text).toBe(every.text)
    expect(once.text).toContain('?default.mjs')
  }, 60_000)

  it('asks no more for a name that `paths` takes only where its file is there', async () => {
    const names = ['first', 'second', 'third']
    const files: Record<string, string> = { 'app/main.js': `${names.map((each) => `import ${each} from '${each}'`).join('\n')}\nconsole.log(${names.join(', ')})\n` }
    for (const each of names) {
      files[`node_modules/${each}/package.json`] = JSON.stringify({ name: each, type: 'module', main: 'index.js' })
      files[`node_modules/${each}/index.js`] = `export default 'the package ${each}'\n`
    }
    const root = tree(files)
    const plain = await bundle(root, false)
    writeFileSync(join(root, 'app/tsconfig.json'), '{ "compilerOptions": { "paths": { "*": ["./*", "./types/*"] } } }')
    const none = await bundle(root, false)
    expect(none.text).toBe((await bundle(root, true)).text)
    expect(none.asked).toBe(plain.asked)
    // A file of that name, in TypeScript though the target says nothing of it, takes the package's place.
    mkdirSync(join(root, 'app/types'))
    writeFileSync(join(root, 'app/types/first.ts'), 'export default "paths" as string\n')
    const taken = await bundle(root, false)
    expect(taken.text).toBe((await bundle(root, true)).text)
    expect(taken.text).toContain('"paths"')
    expect(taken.text).not.toContain('the package first')
  }, 60_000)

  it('asks for each importer where a package is replaced, since the module that replaces it may import the package itself', async () => {
    const root = tree({
      'node_modules/thing/package.json': '{ "name": "thing", "type": "module", "main": "index.js" }',
      'node_modules/thing/index.js': "import { readFileSync } from 'node:fs'\nexport const real = readFileSync('/orivon/app/the real one', 'utf8')\n",
      'node_modules/swap/package.json': '{ "name": "swap", "type": "module", "main": "index.js" }',
      'node_modules/swap/index.js': "import { real } from 'thing'\nexport const who = 'a swap of ' + real\n",
      'app/main.js': "import { who } from 'thing'\nconsole.log(who)\n"
    })
    const replace = { thing: join(root, 'node_modules/swap/index.js') }
    const every = await bundle(root, true, {}, { replace })
    const once = await bundle(root, false, {}, { replace })
    expect(once.text).toBe(every.text)
    expect(once.text).toContain('the real one')
  }, 60_000)

  it('starts afresh on a rebuild', async () => {
    const root = tree({
      'node_modules/later/package.json': '{ "name": "later", "main": "index.js" }',
      'node_modules/later/index.js': 'module.exports = 1\n',
      'main.cjs': "console.log(require('later'))\n"
    })
    const watched = await context({ absWorkingDir: root, entryPoints: ['main.cjs'], bundle: true, write: false, format: 'esm', logLevel: 'silent', plugins: [orivonShimPlugin()] })
    try {
      expect((await watched.rebuild()).outputFiles?.[0]?.text).not.toContain('?require.cjs')
      writeFileSync(join(root, 'node_modules/later/package.json'), '{ "name": "later", "type": "module", "main": "index.js" }')
      writeFileSync(join(root, 'node_modules/later/index.js'), "const one = 1\nexport { one as 'module.exports' }\n")
      expect((await watched.rebuild()).outputFiles?.[0]?.text).toContain('?require.cjs')
    } finally {
      await watched.dispose()
    }
  }, 60_000)
})
