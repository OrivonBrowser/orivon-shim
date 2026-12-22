// The script of a guest's Worker, bundled from guest/entry.ts: what `guest.generated.json` holds, and what the tests
// and scripts/wasix-run.mjs build on the fly so that a change to the guest needs no regeneration to be run.

import { fileURLToPath } from 'node:url'

const ENTRY = fileURLToPath(new URL('../../guest/entry.ts', import.meta.url))
const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url))

/** @param {typeof import('esbuild')} esbuild */
export async function buildGuest (esbuild) {
  const built = await esbuild.build({
    entryPoints: [ENTRY],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    minify: true,
    write: false,
    absWorkingDir: REPO_ROOT,
    logLevel: 'silent'
  })
  return /** @type {{ text: string }} */ (built.outputFiles[0]).text
}
