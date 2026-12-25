// A site that is not cross-origin isolated has no `SharedArrayBuffer` global. Nothing the shim puts in such a page may
// read it as it loads: the bundle of an app's page, the shared runtime, and the script every thread and forked child
// starts from. Each is evaluated here in a fresh Node whose global has been deleted first.

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'
import { runBundles, type Bundle } from './run-bundles.js'

// test:changed reads src/shim/ src/shim-electron/
import { unpack } from '../../worker/tests/support/runtime-source.js'

const SHARED_RUNTIME = fileURLToPath(new URL('../shared-runtime.ts', import.meta.url))
const WORKER_RUNTIME = fileURLToPath(new URL('../../worker/runtime.generated.json', import.meta.url))

// Run first, as a classic script of its own. `postMessage` is what a Worker's global holds and a bare Node's does not.
const NO_SHARED_MEMORY = 'delete globalThis.SharedArrayBuffer; globalThis.self = globalThis; globalThis.postMessage = () => {}'
const LOADED = 'globalThis.out = typeof SharedArrayBuffer'

let dir = ''
beforeAll(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-no-sab-'))) })
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

async function build (entry: string, plugins: esbuild.Plugin[]): Promise<string> {
  const built = await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent', plugins })
  return built.outputFiles[0]?.text ?? ''
}

function loads (bundles: readonly Bundle[], runtime: 'env' | 'none'): void {
  const ran = runBundles(dir, [{ text: NO_SHARED_MEMORY, format: 'iife' }, ...bundles, { text: LOADED, format: 'iife' }], runtime)
  expect(ran.status, ran.stderr).toBe(0)
  expect(ran.out).toBe('undefined')
}

it('a page bundle that imports the modules with threads and children loads', async () => {
  const entry = join(dir, 'page.js')
  writeFileSync(entry, [
    "import * as threads from 'worker_threads'",
    "import * as children from 'child_process'",
    "import * as wasi from 'wasi'",
    "import * as fs from 'fs'",
    'globalThis.kept = [threads, children, wasi, fs]'
  ].join('\n'))
  loads([{ text: await build(entry, [orivonShimPlugin()]), format: 'iife' }], 'none')
}, 60_000)

it('the shared runtime loads', async () => {
  loads([{ text: await build(SHARED_RUNTIME, [orivonShimPlugin()]), format: 'iife' }], 'env')
}, 60_000)

it('the script a thread and a forked child start from loads', () => {
  const { packed } = JSON.parse(readFileSync(WORKER_RUNTIME, 'utf8')) as { packed: string }
  const source = unpack(packed)
  loads([{ text: source, format: 'esm' }], 'none')
}, 60_000)
