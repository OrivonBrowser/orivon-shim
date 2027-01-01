#!/usr/bin/env node
// Does this host's rewriting of a WASIX program once, for the program to be published with it (kernel/programs/runnable.ts):
//   node scripts/wasix-runnable.mjs <program.wasm> [<out.wasm>]
// Without <out.wasm> the program is replaced. One that is rewritten already stays as it is, unless an older host did that whose
// programs grow their memory by what they ask for: it is made to grow by steps.

import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

const [from, to = from] = process.argv.slice(2)
if (from === undefined) {
  process.stderr.write('usage: wasix-runnable.mjs <program.wasm> [<out.wasm>]\n')
  process.exit(64)
}
const folder = mkdtempSync(join(tmpdir(), 'orivon-wasix-runnable-'))
try {
  const prepare = join(folder, 'prepare.mjs')
  await esbuild.build({ entryPoints: [fileURLToPath(new URL('../src/shim/wasix/kernel/programs/prepare.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', outfile: prepare, logLevel: 'error' })
  const { runnable } = await import(pathToFileURL(prepare).href)
  const bytes = new Uint8Array(readFileSync(from))
  const ready = runnable(bytes)
  // Renamed into place, so that nobody reads half of it.
  writeFileSync(`${to}.writing`, ready)
  renameSync(`${to}.writing`, to)
  console.log(`${to}: ${String(ready.length)} bytes${ready === bytes ? ', rewritten before' : ''}`)
} finally {
  rmSync(folder, { recursive: true, force: true })
}
