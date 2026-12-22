// `mock` and `snapshot` are named exports of `node:test` as well as members of its default export: Node's ESM namespace holds
// both, so `import { mock, snapshot } from 'node:test'` must bundle through the plugin (esbuild refuses a name the module does
// not export) and name the same objects `test.mock` and `test.snapshot` answer. Each program runs on Node's own `node:test` and
// in a bundle built through the plugin, plain and minified, and prints the same line.

import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const run = promisify(execFile)
const NODE_MODULES = fileURLToPath(new URL('../../../../node_modules', import.meta.url))

const PROGRAM = String.raw`
import test, { mock, snapshot } from 'node:test'
import * as namespace from 'node:test'
const timers = mock.timers
process.stdout.write(JSON.stringify({
  mockIsTestMock: mock === test.mock,
  mockInNamespace: namespace.mock === mock,
  snapshotIsTestSnapshot: snapshot === test.snapshot,
  snapshotInNamespace: namespace.snapshot === snapshot,
  mockMembers: ['fn', 'method', 'getter', 'setter', 'property', 'reset', 'restoreAll'].map((name) => typeof mock[name]),
  timersAreMockTimers: timers === mock.timers && typeof timers.enable === 'function',
  snapshotMembers: Object.keys(snapshot)
}))
`

let dir = ''
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'orivon-test-named-')) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

async function onNode (): Promise<unknown> {
  const { stdout } = await run(process.execPath, ['--no-warnings', '--input-type=module', '-e', PROGRAM], { maxBuffer: 1 << 26 })
  return JSON.parse(stdout)
}

async function inBundle (minified: boolean): Promise<unknown> {
  const built = await esbuild.build({
    stdin: { contents: PROGRAM, resolveDir: dir, loader: 'js' },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', minify: minified,
    plugins: [orivonShimPlugin()], nodePaths: [NODE_MODULES]
  })
  const file = join(dir, `${minified ? 'minified' : 'plain'}.mjs`)
  writeFileSync(file, built.outputFiles[0]?.text ?? '')
  const { stdout } = await run(process.execPath, ['--no-warnings', file], { cwd: dir, maxBuffer: 1 << 26, timeout: 60_000 })
  return JSON.parse(stdout)
}

describe('import { mock, snapshot } from \'node:test\' in a bundle', () => {
  it('is what Node answers: both names are the objects of the default export', async () => {
    const node = await onNode()
    expect(node).toMatchObject({ mockIsTestMock: true, snapshotIsTestSnapshot: true, mockInNamespace: true, snapshotInNamespace: true })
  })

  it.each([false, true])('answers the same, bundled through the plugin (minified: %s)', async (minified) => {
    expect(await inBundle(minified)).toEqual(await onNode())
  }, 120_000)
})
