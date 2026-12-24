// How often esbuild has to ask the plugin something for a page that imports one built-in. Each call crosses between
// esbuild's process and the plugin's, which is most of what a developer's build costs under `esbuild-wasm`, so a filter
// that widens shows here before it shows as a slow build. The bounds sit a little above what the plugin reaches.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as esbuild from 'esbuild'
import { afterAll, describe, expect, it } from 'vitest'
import { counted, ONE_LINE } from '../../../../scripts/plugin-bench.mjs'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const dir = mkdtempSync(join(tmpdir(), 'orivon-round-trips-'))
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('a page that imports one built-in', () => {
  it('costs a bounded number of calls between esbuild and the plugin', async () => {
    writeFileSync(join(dir, 'page.js'), ONE_LINE)
    const counts: Record<string, number> = {}
    await esbuild.build({ absWorkingDir: dir, entryPoints: ['page.js'], bundle: true, write: false, outfile: 'out.js', logLevel: 'silent', format: 'esm', platform: 'browser', plugins: [counted(orivonShimPlugin(), counts) as esbuild.Plugin] })
    const calls = (kind: string): number => Object.entries(counts).filter(([key]) => key === kind || key.startsWith(`${kind} `)).reduce((sum, [, value]) => sum + value, 0)
    expect(calls('onResolve')).toBeLessThan(550)
    expect(calls('onLoad')).toBeLessThan(340)
    expect(calls('resolve')).toBeLessThan(30)
  }, 60_000)
})
