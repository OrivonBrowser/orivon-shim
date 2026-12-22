// The classes `util` exports keep their names in a bundle built through the plugin, which does not ask esbuild to keep names:
// a class whose body names itself (`new MIMEParams()` inside `MIMEParams`) comes out as `var MIMEParams = class _MIMEParams`,
// so its `name` and what `inspect` prints for an instance read `_MIMEParams`. One program is bundled and run in a fresh Node.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import util from 'util'
const type = new util.MIMEType('text/html;charset=utf-8')
const real = process.getBuiltinModule('node:util')
const report = (api) => ({
  className: api.MIMEParams.name,
  typeName: api.MIMEType.name,
  printed: api.inspect(new api.MIMEType('a/b;c=d').params),
  printedType: api.inspect(type),
  deprecatedName: [api.deprecate(function first () {}, 'x').name, api.deprecate(() => {}, 'y').name].join()
})
console.log(JSON.stringify({ shim: report(util), node: report(real) }))
`

let dir: string
let out: { shim: Record<string, string>, node: Record<string, string> }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-util-names-'))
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

describe('util in a bundle built without keepNames', () => {
  it('names MIMEParams and MIMEType as Node does', () => {
    expect(out.node.className).toBe('MIMEParams')
    expect(out.shim.className).toBe('MIMEParams')
    expect(out.shim.typeName).toBe(out.node.typeName)
  })

  it('prints an instance of MIMEParams and one of MIMEType as Node prints them', () => {
    expect(out.node.printed).toBe('MIMEParams {}')
    expect(out.shim.printed).toBe('MIMEParams {}')
    expect(out.shim.printedType).toBe(out.node.printedType)
  })
})

describe('util.deprecate in a bundle', () => {
  it('names its wrapper as Node does', () => {
    expect(out.shim.deprecatedName).toBe(out.node.deprecatedName)
  })
})
