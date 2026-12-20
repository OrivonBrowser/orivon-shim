// What the `assert` a page build gets says of itself once a bundler has renamed bindings: a function's name is read from
// the bundle, never from the source, since the unit tests run the polyfill unbundled. The program is bundled through the
// plugin, plain and minified, and run in a fresh Node beside Node's own `assert`.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import shim from 'assert'
const real = process.getBuiltinModule('node:assert')
const names = (api) => ({
  module: api.ok.name,
  strict: api.strict.ok.name,
  prototype: api.Assert.prototype.ok.name,
  instance: new api.Assert().ok.name,
  descriptor: Object.getOwnPropertyDescriptor(api.Assert.prototype.ok, 'name'),
  keys: Reflect.ownKeys(api.Assert.prototype.ok).map(String)
})
console.log(JSON.stringify({ shim: names(shim), real: names(real) }))
`

type Names = { module: string, strict: string, prototype: string, instance: string, descriptor: PropertyDescriptor, keys: string[] }

let dir = ''
const outputs: Record<'plain' | 'minified', { shim: Names, real: Names }> = {} as never

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-assert-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  for (const minify of [false, true]) {
    const built = await esbuild.build({
      entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify,
      plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
    })
    const bundle = join(dir, minify ? 'minified.mjs' : 'plain.mjs')
    writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
    const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
    if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
    outputs[minify ? 'minified' : 'plain'] = JSON.parse(run.stdout) as { shim: Names, real: Names }
  }
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('Assert.prototype.ok in a bundle', () => {
  it('is named ok and has the shape of Node\'s', () => {
    const { shim, real } = outputs.plain
    expect(real.prototype).toBe('ok')
    expect(shim).toEqual(real)
  })

  it('keeps its name when the bundle is minified, which renames every other function', () => {
    const { shim, real } = outputs.minified
    expect({ prototype: shim.prototype, instance: shim.instance, descriptor: shim.descriptor, keys: shim.keys }).toEqual({ prototype: real.prototype, instance: real.instance, descriptor: real.descriptor, keys: real.keys })
  })
})
