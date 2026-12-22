import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterAll, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const root = mkdtempSync(join(tmpdir(), 'require-esm-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

function write (path: string, source: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), source)
}

const packages: Record<string, Record<string, string>> = {
  starred: { 'index.js': "export { default } from './lib.cjs'\nexport * from './lib.cjs'\n", 'lib.cjs': 'module.exports = function Starred () {}\nmodule.exports.extra = 1\n' },
  nested: { 'index.js': "export * from './inner.js'\n", 'inner.js': "export * from './lib.cjs'\n", 'lib.cjs': 'module.exports = function Nested () {}\n' },
  named: { 'index.js': "const answer = { named: true }\nexport default 1\nexport { answer as 'module.exports' }\n" },
  defaulted: { 'index.js': "export default function Defaulted () {}\nexport const other = 2\n" },
  plain: { 'index.js': "export const a = 1\n// export * from './lib.cjs'\n", 'lib.cjs': 'module.exports = 1\n' }
}

it('require() of an ES module answers what Node 24 answers', async () => {
  for (const [name, files] of Object.entries(packages)) {
    write(`node_modules/${name}/package.json`, JSON.stringify({ name, type: 'module', main: 'index.js' }))
    for (const [file, source] of Object.entries(files)) write(`node_modules/${name}/${file}`, source)
  }
  write('main.cjs', `const seen = {}
for (const [name, value] of Object.entries({ starred: require('starred'), nested: require('nested'), named: require('named'), defaulted: require('defaulted'), plain: require('plain') })) {
  seen[name] = [typeof value, value.name ?? null, Object.keys(value).sort(), value.__esModule ?? null]
}
console.log(JSON.stringify(seen))
`)
  const node = JSON.parse(execFileSync(process.execPath, [join(root, 'main.cjs')], { encoding: 'utf8' })) as Record<string, unknown[]>
  for (const format of ['cjs', 'esm'] as const) {
    const built = await build({ entryPoints: [join(root, 'main.cjs')], bundle: true, platform: 'node', format, write: false, plugins: [orivonShimPlugin()], logLevel: 'silent' })
    // An ES module output has no `module` of Node's to fall back on: the wrapper must be bundled as CommonJS.
    write(`out.${format === 'esm' ? 'mjs' : 'cjs'}`, built.outputFiles[0]?.text ?? '')
  }
  for (const out of ['out.cjs', 'out.mjs']) {
    const bundled = JSON.parse(execFileSync(process.execPath, [join(root, out)], { encoding: 'utf8' })) as Record<string, unknown[]>
    for (const name of ['starred', 'nested', 'named']) expect(bundled[name]?.slice(0, 2), name).toEqual(node[name]?.slice(0, 2))
    expect(bundled['defaulted']?.[0]).toBe(node['defaulted']?.[0])
    expect(bundled['plain']?.[0]).toBe(node['plain']?.[0])
  }
})
