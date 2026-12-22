// Runs a program by Node, or bundled as a page's with its forked children in the child host's partition
// (./apart-process.mjs), and answers what it printed.

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import esbuild, { type BuildOptions } from 'esbuild'
import { orivonShimPlugin } from '../../../bundler/esbuild-plugin.js'

const here = (file: string): string => fileURLToPath(new URL(file, import.meta.url))
const EARLY = here('../../../worker/early-globals.ts')
const HOST = here('../../../worker/host.ts')

export interface Apart {
  /** What a program printed before `END`, by line. */
  readonly inNode: (name: string, program: string) => Promise<string[]>
  /** `served`: more files of the site's, by name. */
  readonly inTwo: (name: string, program: string, served?: Readonly<Record<string, Uint8Array>>) => Promise<string[]>
  readonly close: () => Promise<void>
}

async function printed (file: string, args: string[], cwd: string): Promise<string[]> {
  const { stdout } = await promisify(execFile)(process.execPath, ['--experimental-wasm-jspi', file, ...args], { cwd, timeout: 45_000 }).catch((error: unknown) => ({ stdout: `${(error as { stdout: string }).stdout}\nfailed: ${String((error as Error).message)}` }))
  const lines = stdout.split('\n').filter((line) => line !== '')
  return lines.at(-1) === 'END' ? lines.slice(0, -1) : lines
}

export async function openApart (): Promise<Apart> {
  const root = await mkdtemp(join(tmpdir(), 'orivon-apart-'))
  const shared = join(root, 'shared')
  await mkdir(shared)
  const common: BuildOptions = { bundle: true, format: 'esm', logLevel: 'silent' }
  await Promise.all([
    esbuild.build({ ...common, entryPoints: [here('./apart-orivon.ts')], platform: 'node', outfile: join(shared, 'orivon.mjs') }),
    esbuild.build({ ...common, entryPoints: [EARLY], platform: 'browser', outfile: join(shared, 'globals.mjs') }),
    esbuild.build({ ...common, entryPoints: [HOST], platform: 'browser', outfile: join(shared, 'host.mjs'), plugins: [orivonShimPlugin()] })
  ])
  return {
    inNode: async (name, program) => {
      const folder = join(root, name, 'node')
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, `${name}.cjs`), program)
      return await printed(join(folder, `${name}.cjs`), [], folder)
    },
    inTwo: async (name, program, served) => {
      const folder = join(root, name)
      const source = join(folder, 'source')
      await mkdir(join(folder, 'page', 'files'), { recursive: true })
      await mkdir(source)
      const file = join(source, `${name}.cjs`)
      await writeFile(file, program)
      await writeFile(join(folder, 'page', 'package.json'), '{"type":"module"}')
      for (const each of ['orivon.mjs', 'globals.mjs', 'host.mjs']) await writeFile(join(folder, 'page', each), `export * from ${JSON.stringify(`../../shared/${each}`)}\n`)
      await esbuild.build({
        entryPoints: [file], absWorkingDir: source, bundle: true, format: 'esm', platform: 'browser', outfile: join(folder, 'page', 'page.js'), logLevel: 'silent', plugins: [orivonShimPlugin({ appRoot: source, builds: 'node' })]
      })
      // A module's own address is where the site serves it.
      for (const each of await readdir(join(folder, 'page'), { recursive: true })) {
        if (!/^(page\.js|orivon-child.*\.mjs)$/.test(each)) continue
        const served = join(folder, 'page', each)
        await writeFile(served, (await readFile(served, 'utf8')).replaceAll('import.meta.url', JSON.stringify(`https://app.test/${each.replaceAll('\\', '/')}`)))
      }
      for (const [each, bytes] of Object.entries(served ?? {})) await writeFile(join(folder, 'page', each), bytes)
      return await printed(here('./apart-process.mjs'), [join(folder, 'page')], folder)
    },
    close: async () => { await rm(root, { recursive: true, force: true }) }
  }
}
