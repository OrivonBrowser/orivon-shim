// Builds a program with the shim's plugin, as an app is built, and runs the bundle in a child Node, so what is
// compared with Node is the whole route: the scan, the carrier, the rewritten files and the shim's async_hooks.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import type { BuildOptions, BuildResult } from 'esbuild'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'
import type { ShimPluginOptions } from '../../bundler/esbuild-plugin.js'

export const REPO = fileURLToPath(new URL('../../../../', import.meta.url))

export type Files = Readonly<Record<string, string>>

/** A folder holding `files`, removed by the caller. */
export function folder (files: Files): string {
  const dir = mkdtempSync(join(tmpdir(), 'orivon-context-'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return dir
}

export const drop = (dir: string): void => { rmSync(dir, { recursive: true, force: true }) }

export async function bundle (dir: string, entry: string, options: BuildOptions = {}, shim: ShimPluginOptions = {}): Promise<BuildResult> {
  return await esbuild.build({
    entryPoints: [join(dir, entry)],
    absWorkingDir: dir,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    outfile: join(dir, 'out.mjs'),
    nodePaths: [join(REPO, 'node_modules')],
    logLevel: 'silent',
    plugins: [orivonShimPlugin(shim)],
    ...options
  })
}

/** What the script prints last, read as JSON. */
export function run (file: string): unknown {
  const child = spawnSync(process.execPath, ['--unhandled-rejections=none', file], { cwd: dirname(file), encoding: 'utf8', timeout: 90_000, maxBuffer: 64 * 1024 * 1024 })
  if (child.status !== 0) throw new Error(`${file} ended with ${String(child.status)}: ${child.stderr}`)
  return JSON.parse(child.stdout.trim().split('\n').at(-1)!)
}
