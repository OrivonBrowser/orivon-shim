// Which packages a build takes: a Node program gets the build Node would load, a page its browser build. A package with
// both (`axios`, `node-fetch`, `agentkeepalive`, `ws`, `debug`) ignores the program's `agent`, or cannot serve, in its
// browser build, so a proxy the program configured would be passed by without a word. esbuild picks the build from
// `platform`, so a build of a Node program made for `platform: 'browser'` is moved to `'node'`, with the format kept.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildOptions } from 'esbuild'

const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '/index.ts', '/index.js']
export function fileAt (path: string): string | undefined {
  // TypeScript writes `./x.js` for `./x.ts`.
  const bases = /\.[cm]?js$/.test(path) ? [path, path.replace(/js$/, 'ts')] : [path]
  for (const base of bases) {
    for (const extension of EXTENSIONS) {
      const candidate = `${base}${extension}`
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    }
  }
  return undefined
}

/** What the plugin's `builds` and `role` options say: an Electron app's main and utility programs are Node programs. */
export function takesNodeBuilds (builds: 'node' | 'browser' | undefined, role: string | undefined): boolean {
  if (builds !== undefined) return builds === 'node'
  return role === 'main' || role === 'process'
}

/** Moves a `platform: 'browser'` build (esbuild's default) of a Node program to `'node'`, keeping the format it had. */
export function useNodeBuilds (options: BuildOptions): void {
  if (options.platform === 'node' || options.platform === 'neutral') return
  options.platform = 'node'
  if (options.format === undefined && options.bundle === true) options.format = 'iife'
}

/**
 * The file of a package's `node` export, for a package whose browser build holds only part of it, so that a page too
 * takes the whole: `unicorn-magic`, which `execa` asks for `toPath`.
 */
export const NODE_EXPORT_EVERYWHERE = /^unicorn-magic$/

export function nodeExportOf (dir: string): string | undefined {
  type Node = string | { default?: string, import?: string } | undefined
  const { exports } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { exports?: { node?: Node, '.'?: { node?: Node } } }
  const node = (exports?.['.'] ?? exports)?.node
  const file = typeof node === 'string' ? node : node?.default ?? node?.import
  return file === undefined ? undefined : join(dir, file)
}
