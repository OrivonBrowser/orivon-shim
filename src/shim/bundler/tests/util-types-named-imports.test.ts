// `util/types` in a bundle built through the plugin: every name Node's module exports is a named export of the page's, so
// `import { isBigIntObject, isKeyObject } from 'util/types'` builds, and `isKeyObject` answers for the keys that the
// `crypto` of the same bundle makes, under Node's name, minified too. One program is bundled and run in a fresh Node
// beside Node's own module.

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
import { createSecretKey } from 'crypto'
const real = process.getBuiltinModule('node:util/types')
console.log(JSON.stringify({
  missing: Object.keys(real).filter((name) => !(name in namespace)),
  boxed: [isBigIntObject(Object(1n)), isBigIntObject(1n), isBigIntObject({})],
  keys: [isKeyObject(createSecretKey(new Uint8Array([1]))), isKeyObject({}), isKeyObject.name]
}))
`

let dir: string
let out: { missing: string[], boxed: boolean[], keys: unknown[] }

async function run (minify: boolean): Promise<typeof out> {
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, minify, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
  })
  const bundle = join(dir, `bundle-${String(minify)}.mjs`)
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const ran = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
  if (ran.status !== 0) throw new Error(`the bundle failed: ${ran.stderr.slice(0, 600)}`)
  return JSON.parse(ran.stdout) as typeof out
}

let minified: typeof out

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-util-types-'))
  out = await run(false)
  minified = await run(true)
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('util/types in a plugin bundle', () => {
  it('builds with a named import of isBigIntObject and isKeyObject, and exports every name Node\'s module does', () => {
    expect(out.missing).toEqual([])
  })

  it('answers isBigIntObject as Node does', () => {
    expect(out.boxed).toEqual([true, false, false])
  })

  it('answers isKeyObject for a key crypto made, under Node\'s name, minified too', () => {
    expect(out.keys).toEqual([true, false, 'isKeyObject'])
    expect(minified.keys).toEqual([true, false, 'isKeyObject'])
  })
})
