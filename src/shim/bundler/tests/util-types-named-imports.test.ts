// `util/types` in a bundle built through the plugin: every name Node's module exports is a named export of the page's, so
// `import { isBigIntObject } from 'util/types'` builds, and `isKeyObject`, which needs a class this build has not got, is
// there and refuses by name when it is called. One program is bundled and run in a fresh Node beside Node's own module.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import { isBigIntObject, isKeyObject } from 'util/types'
import * as namespace from 'util/types'
const real = process.getBuiltinModule('node:util/types')
const refusal = (() => { try { isKeyObject({}); return 'answered' } catch (error) { return String(error.message).slice(0, 120) } })()
console.log(JSON.stringify({
  missing: Object.keys(real).filter((name) => !(name in namespace)),
  boxed: [isBigIntObject(Object(1n)), isBigIntObject(1n), isBigIntObject({})],
  refusal
}))
`

let dir: string
let out: { missing: string[], boxed: boolean[], refusal: string }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-util-types-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
  })
  const bundle = join(dir, 'bundle.mjs')
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
  if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
  out = JSON.parse(run.stdout) as typeof out
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('util/types in a plugin bundle', () => {
  it('builds with a named import of isBigIntObject and isKeyObject, and exports every name Node\'s module does', () => {
    expect(out.missing).toEqual([])
  })

  it('answers isBigIntObject as Node does', () => {
    expect(out.boxed).toEqual([true, false, false])
  })

  it('refuses isKeyObject by name, as its row says', () => {
    expect(out.refusal).toContain('util.types.isKeyObject')
  })
})
