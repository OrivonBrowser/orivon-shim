import { build } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeOrivon } from '../../tests/support/support-surface.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const inputs = async (modules?: 'shared'): Promise<string[]> => {
  const built = await build({
    stdin: { contents: "import { app } from 'electron'\nconsole.log(app)", resolveDir: process.cwd(), loader: 'js' },
    bundle: true,
    write: false,
    metafile: true,
    platform: 'browser',
    format: 'esm',
    logLevel: 'silent',
    plugins: [orivonShimPlugin(modules === undefined ? {} : { modules })]
  })
  return Object.keys(built.metafile.inputs)
}

describe('`electron` in a bundle with no boot', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('is the module that carries the built-ins, and not in a bundle that shares its modules', async () => {
    expect((await inputs()).some((path) => path.endsWith('bundler/page-electron.ts'))).toBe(true)
    expect((await inputs('shared')).some((path) => path.includes('page-electron'))).toBe(false)
  })

  it('gives its runtime the Node layer `session`, `net`, downloads and `nativeImage` read', async () => {
    vi.resetModules()
    vi.stubGlobal('orivon', fakeOrivon())
    await import('../page-electron.js')
    const { pageRuntimeOf } = await import('../../../shim-electron/runtime.js')
    const runtime = pageRuntimeOf()
    expect(runtime).toBeDefined()
    expect(typeof (runtime!.require('fs') as { readFileSync: unknown }).readFileSync).toBe('function')
    expect(typeof (runtime!.require('fs') as { promises: { writeFile: unknown } }).promises.writeFile).toBe('function')
    for (const name of ['http', 'https', 'zlib', 'dns', 'crypto', 'stream', 'buffer']) expect(runtime!.require(name), name).toBeDefined()
  })
})
