// The shell, utilities and font a build lays beside a site's pages, for a site that can start a program.

import { build } from 'esbuild'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { orivonShimPlugin, packagedPrograms, startsPrograms } from '../esbuild-plugin.js'
import { orivonShim } from '../vite.js'

const folders: string[] = []
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })

async function built (contents: string): Promise<string> {
  const outdir = mkdtempSync(join(tmpdir(), 'orivon-programs-'))
  folders.push(outdir)
  await build({ stdin: { contents, resolveDir: outdir }, outdir, bundle: true, format: 'esm', platform: 'browser', logLevel: 'silent', plugins: [orivonShimPlugin()] })
  return outdir
}

describe('the carried programs', () => {
  it('are each under a megabyte, with their licences', () => {
    const files = packagedPrograms()
    expect(files.map((file) => file.name).sort()).toEqual(['DejaVuSans.ttf.gzip', 'LICENSE.dash.txt', 'LICENSE.dejavu.txt', 'LICENSE.toybox.txt', 'dash.wasm.gzip', 'stty.wasm.gzip', 'toybox.wasm.gzip'].map((name) => `orivon-programs/${name}`).sort())
    for (const file of files) expect(statSync(file.path).size, file.name).toBeLessThan(1024 * 1024)
  })

  it('are laid beside the output of a site that asks for child_process, and of no other', async () => {
    const runs = await built("import { spawn } from 'child_process'\nconsole.log(spawn)")
    for (const file of packagedPrograms()) expect(existsSync(join(runs, file.name)), file.name).toBe(true)
    expect(existsSync(join(await built('console.log(1)'), 'orivon-programs'))).toBe(false)
  }, 60_000)

  it('are told apart by the module a Vite or webpack site maps child_process to', () => {
    expect(startsPrograms('/site/node_modules/orivon-shim/dist/node/child_process.js')).toBe(true)
    expect(startsPrograms('/site/node_modules/orivon-shim/dist/node/fs.js')).toBe(false)
    const emitted: string[] = []
    const plugin = orivonShim().find(({ name }) => name === 'orivon-shim-context') as unknown as { generateBundle: (options: object, bundle: object) => void }
    const bundle = (ids: string[]): void => { plugin.generateBundle.call({ getModuleIds: () => ids, emitFile: (file: { fileName: string }) => { emitted.push(file.fileName) } }, {}, {}) }
    bundle(['/site/src/main.js'])
    expect(emitted).toEqual([])
    bundle(['/site/node_modules/orivon-shim/dist/node/child_process.js'])
    expect(emitted).toEqual(expect.arrayContaining(packagedPrograms().map((file) => file.name)))
    // What `node -e` runs in and the page's helper, which are laid with them.
    expect(emitted).toEqual(expect.arrayContaining(['orivon-node.js', 'orivon-shim-sync-agent.js']))
  })
})
