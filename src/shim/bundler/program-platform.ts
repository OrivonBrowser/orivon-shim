// Which packages a build takes: a Node program gets the build Node would load, a page its browser build. A package with
// both (`axios`, `node-fetch`, `agentkeepalive`, `ws`, `debug`) ignores the program's `agent`, or cannot serve, in its
// browser build, so a proxy the program configured would be passed by without a word. esbuild picks the build from
// `platform`, so a build of a Node program made for `platform: 'browser'` is moved to `'node'`, with the format kept.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import type { BuildOptions } from 'esbuild'
import { maskSource } from './source-mask.ts'

/** Modules no page code reaches for unless it runs as a Node program. */
const PROGRAM_ONLY = /^(?:node:)?(?:child_process|cluster|dgram)$/
/** An HTTP agent of its own package: a proxy or a connection pool, which a browser build never reads. */
const AGENT_PACKAGE = /^(?:agentkeepalive|tunnel|(?:@[\w.-]+\/)?(?:[\w.-]*-)?agent)$/
const NETWORK = /^(?:node:)?(?:https?|http2|net|tls)$|^ws$/
const AGENT_USE = /\.Agent\b|\bglobalAgent\b|\bagent\s*:|[{,]\s*agent\s*[,}]/
const SERVES = /\bcreate(?:Secure)?Server\b|\bWebSocketServer\b/

const SPECIFIER = /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*(['"])/g
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '/index.ts', '/index.js']
/** A build's own files are far fewer; past this the rest is not read. */
const FILES_READ = 3000

/** The specifiers `source` imports or requires, read where the masked text shows code. */
function specifiersOf (source: string, mask: string): string[] {
  const found: string[] = []
  for (const match of mask.matchAll(SPECIFIER)) {
    const start = match.index + match[0].length
    const end = source.indexOf(match[1] as string, start)
    if (end > start) found.push(source.slice(start, end))
  }
  return found
}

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

/** True where one of the build's own files does what only a Node program does. */
function doesNodeWork (source: string): boolean {
  if (/^#!.*\bnode\b/.test(source)) return true
  const mask = maskSource(source)
  const specifiers = specifiersOf(source, mask)
  if (specifiers.some((specifier) => PROGRAM_ONLY.test(specifier) || AGENT_PACKAGE.test(specifier))) return true
  if (/\bhttps?Agent\b/.test(mask)) return true
  return specifiers.some((specifier) => NETWORK.test(specifier)) && (AGENT_USE.test(mask) || SERVES.test(mask))
}

interface Entry { readonly source: string, readonly folder: string }

function entriesOf (options: BuildOptions, root: string): Entry[] {
  const listed = options.entryPoints
  const names: string[] = listed === undefined ? []
    : Array.isArray(listed) ? listed.map((entry) => typeof entry === 'string' ? entry : entry.in)
      : Object.values(listed)
  const entries: Entry[] = []
  for (const name of names) {
    const file = fileAt(resolve(root, name))
    if (file !== undefined) entries.push({ source: readFileSync(file, 'utf8'), folder: dirname(file) })
  }
  const stdin = options.stdin
  if (stdin !== undefined) entries.push({ source: String(stdin.contents), folder: resolve(root, stdin.resolveDir ?? '.') })
  return entries
}

/**
 * Whether the files the build's entry points reach by a path, outside `node_modules` and `skip` (the shim's own
 * sources), include one that does what only a Node program does.
 */
export function isNodeProgram (options: BuildOptions, skip: string): boolean {
  const root = resolve(options.absWorkingDir ?? process.cwd())
  const pending = entriesOf(options, root).filter((entry) => !`${entry.folder}${sep}`.startsWith(skip))
  const seen = new Set<string>()
  while (pending.length > 0 && seen.size < FILES_READ) {
    const { source, folder } = pending.pop() as Entry
    if (doesNodeWork(source)) return true
    for (const specifier of specifiersOf(source, maskSource(source))) {
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) continue
      const file = fileAt(resolve(folder, specifier))
      if (file === undefined || seen.has(file) || file.startsWith(skip) || /[\\/]node_modules[\\/]/.test(file) || !/\.[cm]?[jt]sx?$/.test(file)) continue
      seen.add(file)
      pending.push({ source: readFileSync(file, 'utf8'), folder: dirname(file) })
    }
  }
  return false
}

/** What the plugin's `program` and `role` options say, and the build's own files where neither does. */
export function takesNodeBuilds (options: BuildOptions, program: 'node' | 'page' | undefined, role: string | undefined, skip: string): boolean {
  if (program !== undefined) return program === 'node'
  if (role !== undefined) return role === 'main' || role === 'process'
  return isNodeProgram(options, skip)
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
