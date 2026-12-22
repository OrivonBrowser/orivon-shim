// `node:test` in an app built through the plugin: a test made, a subtest run or an error thrown after an `await` belongs to
// the test it came from, as in Node.

import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import esbuild from 'esbuild'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const run = promisify(execFile)
const NODE_MODULES = fileURLToPath(new URL('../../../../node_modules', import.meta.url))

const APP = `
import { test, describe, it, beforeEach } from 'node:test'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
test('parent', async () => {
  await sleep(5)
  await test('made after an await', () => {})
  await test('failing, made after an await', () => { throw new Error('inner') })
})
test('siblings', async (t) => {
  await Promise.all([
    t.test('one', async () => { await sleep(10); await test('under one', () => {}) }),
    t.test('two', async () => { await sleep(1); await test('under two', () => {}) })
  ])
})
describe('suite', () => {
  beforeEach(async () => { await sleep(1) })
  it('passes', async () => { await sleep(1) })
  it('rejects', async () => { await sleep(1); throw new Error('rejected') })
})
`

/** The tree and the counts of a `spec` report, without the durations and the failure details after them. */
const scrub = (report: string): string[] => (report.split('✖ failing tests:')[0] ?? '').split('\n')
  .map((line) => line.replace(/ \([\d.]+ms\)$/, ''))
  .filter((line) => /^\s*[▶✔✖﹣ℹ]/.test(line) && !line.includes('duration_ms'))

let dir = ''
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'orivon-test-context-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const output = async (args: string[]): Promise<{ code: number, lines: string[] }> => {
  try {
    const { stdout } = await run(process.execPath, args, { cwd: dir, timeout: 60_000 })
    return { code: 0, lines: scrub(stdout) }
  } catch (error) {
    const failed = error as { code?: number, stdout?: string }
    return { code: failed.code ?? -1, lines: scrub(failed.stdout ?? '') }
  }
}

it('keeps a test made after an await under the test that made it', async () => {
  writeFileSync(join(dir, 'app.mjs'), APP)
  const built = await esbuild.build({
    entryPoints: [join(dir, 'app.mjs')], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [NODE_MODULES]
  })
  writeFileSync(join(dir, 'bundle.mjs'), built.outputFiles[0]?.text ?? '')
  const node = await output(['--no-warnings', '--test-reporter=spec', 'app.mjs'])
  const shim = await output(['--no-warnings', 'bundle.mjs'])
  expect(node.lines.length).toBeGreaterThan(10)
  expect(shim.lines).toEqual(node.lines)
  expect(shim.code).toBe(node.code)
}, 120_000)
