// Bundles server.mjs for the Orivon browser: node build.mjs
// The shim's plugin points every Node builtin at the shim, and the SQLite engine's
// WebAssembly file is copied beside the bundle, where the engine looks for it.
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { orivonShimPlugin, shimAssets } from '@orivon/shim'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = join(here, 'dist')

await build({
  entryPoints: [join(here, 'server.mjs')],
  outfile: join(outDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  plugins: [orivonShimPlugin()]
})

mkdirSync(outDir, { recursive: true })
for (const { name, path } of shimAssets()) copyFileSync(path, join(outDir, name))
