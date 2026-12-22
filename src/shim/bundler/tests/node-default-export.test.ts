// A default import of a package whose page build is an ES module with no default, and whose Node build is CommonJS
// (node-default-export.ts). The program runs in Node, as files, and in a bundle built through the plugin.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import esbuild from 'esbuild'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import { runBundles } from './run-bundles.js'

let dir = ''
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-node-default-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const FILES: Readonly<Record<string, string>> = {
  'node_modules/dual/package.json': JSON.stringify({ name: 'dual', exports: { '.': { node: './cjs.js', default: './esm/index.js' } } }),
  'node_modules/dual/cjs.js': "class Box {}\nexports.Box = Box\nexports.twice = (n) => n * 2\n",
  'node_modules/dual/esm/index.js': "export class Box {}\nexport const twice = (n) => n * 2\n",
  'named.mjs': "import { Box } from 'dual'\nexport const Named = Box\n",
  'main.mjs': `
import dual from 'dual'
import { Named } from './named.mjs'
const later = await import('dual')
globalThis.out = [dual.twice(2), dual.Box === Named, later.default.Box === Named, later.twice(3)]
`
}

it('gives a default import what Node gives it, from the one copy the named imports use', async () => {
  for (const [path, contents] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), contents)
  }
  writeFileSync(join(dir, 'report.cjs'), "process.on('exit', () => process.stdout.write(JSON.stringify(globalThis.out)))")
  const real = spawnSync(process.execPath, ['--require', join(dir, 'report.cjs'), join(dir, 'main.mjs')], { encoding: 'utf8' })
  const built = await esbuild.build({ entryPoints: ['main.mjs'], absWorkingDir: dir, bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
  const ran = runBundles(dir, [{ text: built.outputFiles[0]!.text, format: 'esm' }], 'none')
  expect(ran.stderr).toBe('')
  expect(ran.out).toEqual(JSON.parse(real.stdout))
  expect(ran.out).toEqual([4, true, true, 6])
})

// `fflate` is asked for by the plugin itself, for a package of its own (`fast-png`). A step that asked back never got an answer, and
// esbuild's memory grew until the machine stopped it.
it('answers a request another step of the plugin makes', async () => {
  const root = realpathSync(join(import.meta.dirname, '../../../..'))
  const built = await esbuild.build({ stdin: { contents: "export { decode } from 'fast-png'", resolveDir: root }, bundle: true, format: 'esm', platform: 'browser', write: false, metafile: true, logLevel: 'silent', plugins: [orivonShimPlugin()] })
  expect(Object.keys(built.metafile.inputs).filter((path) => path.includes('fflate')).length).toBeGreaterThan(0)
}, 20_000)
