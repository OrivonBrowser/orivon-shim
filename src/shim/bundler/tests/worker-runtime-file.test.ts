// `workerRuntime: 'file'`: the Worker runtimes are files beside the bundle and the bundle holds their address alone.
// The page's build is run in a context with what a page has and a Worker that records what it is given.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin, type ShimPluginOptions } from '../esbuild-plugin.js'
import wasixRuntime from '../../worker/runtime-wasix.generated.json'
import windowPart from '../../worker/runtime-wasix-window.generated.json'
import { runtimeSource, unpack } from '../../worker/tests/support/runtime-source.js'

const PROGRAM = `
import { fork } from 'child_process'
globalThis.start = () => fork('./child.js')
`

let dir = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-runtime-file-'))
  writeFileSync(join(dir, 'app.mjs'), PROGRAM)
  writeFileSync(join(dir, 'child.js'), 'process.send(1)\n')
})

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

async function build (out: string, options: ShimPluginOptions, more: esbuild.BuildOptions = {}): Promise<esbuild.BuildResult> {
  return await esbuild.build({
    entryPoints: [join(dir, 'app.mjs')], absWorkingDir: dir, bundle: true, platform: 'browser', format: 'iife', outdir: join(dir, out), minify: true, logLevel: 'silent',
    plugins: [orivonShimPlugin({ appRoot: dir, ...options })], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))], ...more
  })
}

const read = (path: string): string => readFileSync(join(dir, path), 'utf8')

describe('the Worker runtime as a file beside the bundle', () => {
  it('writes the scripts, keeps them out of the bundle and says to list them', async () => {
    const result = await build('out-file', { workerRuntime: 'file' })
    expect(read('out-file/orivon-shim-worker.js') === runtimeSource).toBe(true)
    expect(read('out-file/orivon-shim-worker-wasix.js') === unpack(wasixRuntime.packed)).toBe(true)
    // The window part comes before the kernel's script, in one file.
    expect(read('out-file/orivon-shim-worker-wasix-window.js') === unpack(windowPart.packed) + unpack(wasixRuntime.packed)).toBe(true)
    const said = result.warnings.map((warning) => warning.text).join('\n')
    expect(said).toContain('orivon-shim-worker.js')
    expect(said).toContain('"assets"')
    await build('out-bundle', {})
    expect(existsSync(join(dir, 'out-bundle/orivon-shim-worker.js'))).toBe(false)
    const difference = statSync(join(dir, 'out-bundle/app.js')).size - statSync(join(dir, 'out-file/app.js')).size
    expect(difference).toBeGreaterThan(7_000_000)
  }, 180_000)

  it('names the one copy from a child\'s bundle, from the folder the child\'s is in', async () => {
    writeFileSync(join(dir, 'parent.mjs'), "import { fork } from 'child_process'\nfork('./nested.js')\n")
    writeFileSync(join(dir, 'nested.js'), "const { fork } = require('child_process')\nfork('./child.js')\n")
    await build('out-nested', { workerRuntime: 'file' }, { entryPoints: [join(dir, 'parent.mjs')], minify: false })
    expect(existsSync(join(dir, 'out-nested/orivon-child/orivon-shim-worker.js'))).toBe(false)
    expect(existsSync(join(dir, 'out-nested/orivon-shim-worker.js'))).toBe(true)
    const child = read('out-nested/orivon-child/nested.mjs')
    expect(child).toContain('"../orivon-shim-worker.js"')
    expect(child.length).toBeLessThan(statSync(join(dir, 'out-nested/orivon-shim-worker.js')).size)
  }, 180_000)

  it('says nothing of the files that the manifest lists, and writes none with write: false', async () => {
    mkdirSync(join(dir, 'out-listed/.well-known'), { recursive: true })
    writeFileSync(join(dir, 'out-listed/.well-known/orivon.json'), JSON.stringify({ assets: ['orivon-shim-worker.js', 'orivon-shim-worker-wasix.js', 'orivon-shim-worker-wasix-window.js'] }))
    const listed = await build('out-listed', { workerRuntime: 'file' })
    expect(listed.warnings.filter((warning) => warning.id === 'orivon-shim-worker-runtime')).toEqual([])
    const unwritten = await build('out-unwritten', { workerRuntime: 'file' }, { write: false })
    expect(unwritten.warnings.filter((warning) => warning.id === 'orivon-shim-worker-runtime')).toHaveLength(3)
    expect(existsSync(join(dir, 'out-unwritten/orivon-shim-worker.js'))).toBe(false)
  }, 180_000)

  it.each(['iife', 'esm'] as const)('starts a child from the file beside an %s bundle, and says which to serve where it is missing', async (format) => {
    const out = `out-run-${format}`
    await build(out, { workerRuntime: 'file' }, { format, ...(format === 'esm' ? { define: { 'import.meta.url': '"https://app.test/js/app.js"' } } : {}) })
    const workers: Array<{ address: string, target: EventTarget }> = []
    class FakeWorker extends EventTarget {
      onmessage = null
      onerror = null
      constructor (address: string) { super(); workers.push({ address, target: this }) }
      postMessage (): void {}
      terminate (): void {}
    }
    const scope: Record<string, unknown> = {
      Worker: FakeWorker, URL, Blob, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, performance, console, crypto: globalThis.crypto,
      Event, EventTarget, MessageChannel, MessagePort, BroadcastChannel, AbortController, AbortSignal, DOMException, structuredClone, atob, btoa, Response, DecompressionStream,
      process, orivon: {}, document: Object.assign(new EventTarget(), { currentScript: { tagName: 'SCRIPT', src: 'https://app.test/js/app.js' } }), location: new URL('https://app.test/page')
    }
    scope.self = scope.window = createContext(scope)
    runInContext(read(`${out}/app.js`), scope)
    runInContext('start()', scope)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(workers.map((worker) => worker.address)).toEqual(['https://app.test/js/orivon-shim-worker.js'])
    const event = new Event('error')
    workers[0]!.target.dispatchEvent(event)
    expect((event as Event & { message?: string }).message).toContain('serve orivon-shim-worker.js there')
  }, 180_000)
})
