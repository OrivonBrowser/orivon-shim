// index.js is esbuild-plugin.ts and the files it imports from this folder, bundled into one file with their types
// removed, and index.d.ts is the declarations of esbuild-plugin.ts. A port loads the plugin from an installed package,
// and Node refuses to strip types from a file below node_modules, so the package's "." export is plain JavaScript.
// Both are generated: this fails when either is stale. Run with ORIVON_WRITE_PLUGIN_JS=1 to rewrite them after
// editing esbuild-plugin.ts or a file it imports.
//
// esbuild writes the JavaScript, and its version is pinned exactly in package.json, so the same source gives
// the same file on every machine.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { expect, it } from 'vitest'
import * as plugin from '../esbuild-plugin.js'

const SOURCE = fileURLToPath(new URL('../esbuild-plugin.ts', import.meta.url))
const GENERATED_JS = fileURLToPath(new URL('../index.js', import.meta.url))
const GENERATED_DTS = fileURLToPath(new URL('../index.d.ts', import.meta.url))
const HEADER = '// Generated from esbuild-plugin.ts and the files it imports, which hold the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.\n'
const WRITE = process.env.ORIVON_WRITE_PLUGIN_JS === '1'

/** One file: the plugin's own imports are inside it, and Node's modules stay imports. A file is named by its place in this folder, never by the machine's path to it. */
function generatedJs (): string {
  const built = esbuild.buildSync({
    entryPoints: [SOURCE], absWorkingDir: dirname(SOURCE), bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22', charset: 'utf8', write: false, logLevel: 'silent'
  })
  return `${HEADER}${built.outputFiles[0]?.text ?? ''}`
}

function generatedDts (): string {
  const out = mkdtempSync(join(tmpdir(), 'orivon-plugin-dts-'))
  try {
    const tsc = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc')
    execFileSync(process.execPath, [
      tsc, '--ignoreConfig', '--declaration', '--emitDeclarationOnly', '--noEmit', 'false', '--outDir', out,
      '--target', 'ES2023', '--module', 'ESNext', '--moduleResolution', 'bundler', '--strict', '--skipLibCheck', '--types', 'node',
      '--allowImportingTsExtensions', SOURCE
    ], { stdio: 'pipe' })
    return `${HEADER}${readFileSync(join(out, 'esbuild-plugin.d.ts'), 'utf8')}`
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

it('index.js is the current esbuild-plugin.ts without its types', () => {
  const fresh = generatedJs()
  if (WRITE) writeFileSync(GENERATED_JS, fresh)
  expect(readFileSync(GENERATED_JS, 'utf8'), 'stale: rerun with ORIVON_WRITE_PLUGIN_JS=1').toBe(fresh)
})

it('index.d.ts is the current declarations of esbuild-plugin.ts', () => {
  const fresh = generatedDts()
  if (WRITE) writeFileSync(GENERATED_DTS, fresh)
  expect(readFileSync(GENERATED_DTS, 'utf8'), 'stale: rerun with ORIVON_WRITE_PLUGIN_JS=1').toBe(fresh)
  // It is the one declaration file the package ships for the plugin: a type declared in another file of this folder would not be found.
  expect(fresh).not.toMatch(/from '\.{1,2}\//)
}, 60_000)

it('index.js imports nothing but Node\'s own modules', () => {
  const imported = [...generatedJs().matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1])
  expect(imported.length).toBeGreaterThan(0)
  expect(imported.filter((specifier) => specifier?.startsWith('node:') !== true)).toEqual([])
})

it('index.js exports what esbuild-plugin.ts exports', async () => {
  const generated = await import('../index.js') as Record<string, unknown>
  expect(Object.keys(generated).sort()).toEqual(Object.keys(plugin).sort())
  expect(generated.virtualRoot).toBe(plugin.virtualRoot)
})
