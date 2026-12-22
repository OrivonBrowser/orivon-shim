// `spawnSync`, `execSync` and `execFileSync` on a page run in the shim's synchronous helper, which loads the module
// child-process/sync-run.ts from a file beside the helper's own. A bundle that names one of the three gets that file
// written into its output folder, built from the same shim as the bundle. Like the plugin, erasable TypeScript with `node:` imports only.

import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, PluginBuild } from 'esbuild'

const SHIM_DIR = fileURLToPath(new URL('../', import.meta.url))
const RUN_ENTRY = join(SHIM_DIR, 'child-process', 'sync-run.ts')
/** The name fs/sync-agent.ts asks for. */
export const RUN_FILE = 'orivon-shim-sync-run.js'
const NAMED = /\b(?:spawnSync|execSync|execFileSync|execaSync)\b/

function source (path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

export function registerSyncChild (build: PluginBuild, shimPlugin: () => Plugin): void {
  const options = build.initialOptions
  const entries = Array.isArray(options.entryPoints) ? options.entryPoints : Object.values(options.entryPoints ?? {})
  // The build of the run file itself.
  if (entries.some((entry) => (typeof entry === 'string' ? entry : entry.in) === RUN_ENTRY)) return
  const own = `${join(realpathSync(join(SHIM_DIR, '..')))}${sep}`
  const real = (path: string): string => {
    try {
      return realpathSync(path)
    } catch {
      return path
    }
  }
  options.metafile = true
  build.onEnd(async (result) => {
    const folder = options.outdir ?? (options.outfile === undefined ? undefined : dirname(options.outfile))
    if (result.errors.length > 0 || folder === undefined || options.write === false || result.metafile === undefined) return
    const working = options.absWorkingDir ?? process.cwd()
    const named = Object.keys(result.metafile.inputs).some((input) => {
      const path = real(resolve(working, input))
      return !path.startsWith(own) && NAMED.test(source(path))
    })
    if (!named) return
    await build.esbuild.build({
      entryPoints: [RUN_ENTRY],
      outfile: join(resolve(working, folder), RUN_FILE),
      bundle: true,
      format: 'esm',
      platform: 'browser',
      minify: true,
      legalComments: 'eof',
      logLevel: 'silent',
      plugins: [shimPlugin()]
    })
  })
}
