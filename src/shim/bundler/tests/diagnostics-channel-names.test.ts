// The classes `diagnostics_channel` hands an app keep Node's names in a bundle built through the plugin, plain and
// minified: a minifier renames a class, so what `constructor.name` reads on a channel is `Ua` unless the name is pinned.
// One program is bundled and run in a fresh Node that reads the shim's module beside Node's own.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import shim from 'diagnostics_channel'
const real = process.getBuiltinModule('node:diagnostics_channel')
const names = (api) => ({ channelClass: api.Channel.name, channel: api.channel('names').constructor.name, tracing: api.tracingChannel('names').constructor.name })
console.log(JSON.stringify({ shim: names(shim), node: names(real) }))
`

let dir = ''
const outs = new Map<boolean, { shim: Record<string, string>, node: Record<string, string> }>()

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-dc-names-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM)
  for (const minify of [false, true]) {
    const built = await esbuild.build({
      entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify,
      plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
    })
    const bundle = join(dir, `bundle-${String(minify)}.mjs`)
    writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
    const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
    if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
    outs.set(minify, JSON.parse(run.stdout) as { shim: Record<string, string>, node: Record<string, string> })
  }
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe.each([false, true])('diagnostics_channel in a bundle built through the plugin (minified: %s)', (minify) => {
  it('names Channel and TracingChannel as Node does', () => {
    const out = outs.get(minify)
    expect(out?.node).toEqual({ channelClass: 'Channel', channel: 'Channel', tracing: 'TracingChannel' })
    expect(out?.shim).toEqual(out?.node)
  })
})
