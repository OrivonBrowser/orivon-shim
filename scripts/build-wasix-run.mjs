// Builds dist/wasix-run/: the kernel and the guest's script that scripts/wasix-run.mjs runs from an installed package,
// which has neither esbuild nor a compiler of TypeScript. `prepack` runs it; a checkout builds its own on the fly.

import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { buildGuest } from '../src/shim/wasix/tests/support/guest-bundle.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = fileURLToPath(new URL('../dist/wasix-run/', import.meta.url))

mkdirSync(out, { recursive: true })
await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/shim/wasix/tests/support/run-program.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'es2022',
  outfile: `${out}harness.mjs`,
  logLevel: 'error',
  absWorkingDir: root
})
writeFileSync(`${out}guest.js`, await buildGuest(esbuild))
