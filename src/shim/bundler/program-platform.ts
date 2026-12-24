// Which packages a build takes: a Node program gets the build Node would load, a page its browser build. A package with
// both (`axios`, `node-fetch`, `agentkeepalive`, `ws`, `debug`) ignores the program's `agent`, or cannot serve, in its
// browser build, so a proxy the program configured would be passed by without a word. esbuild picks the build from
// `platform`, so a build of a Node program made for `platform: 'browser'` is moved to `'node'`, with the format kept.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import type { BuildOptions, PluginBuild } from 'esbuild'
import { literalSpecifiers, marked } from './resolve-filters.ts'
import type { BareHook } from './resolve-filters.ts'
import type { SourceStep } from './source-pass.ts'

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

/**
 * Thread pools whose browser build speaks only to a web Worker. The plugin builds a thread's script for Node, so a page
 * that runs one takes the pool's Node build too, and both ends speak through `worker_threads`.
 */
export const THREAD_POOLS = /^(?:workerpool|threads)(?:\/|$)/
const IN_THREAD_POOL = /[\\/]node_modules[\\/](?:workerpool|threads)[\\/]/

/** The keys of the `browser` map of the package at `dir`: what esbuild would swap or leave out for a page. */
function browserKeys (file: string): ReadonlySet<string> {
  const dir = /^.*[\\/]node_modules[\\/](?:workerpool|threads)(?=[\\/])/.exec(file)?.[0]
  if (dir === undefined) return new Set()
  const { browser } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { browser?: unknown }
  return new Set(typeof browser === 'object' && browser !== null ? Object.keys(browser) : [])
}

/** The file Node would load for `request` from `folder`, or undefined where there is none. */
function asNode (request: string, folder: string): string | undefined {
  try { return createRequire(join(folder, 'orivon-lookup.js')).resolve(request) } catch { return undefined }
}

/** Written after a specifier inside a thread pool that the source pass found to go elsewhere in Node than in a page. */
const POOL_MARK = '?orivon-pool'

/** Where `request`, written in `file`, goes in Node, when a thread pool's own files or `browser` map would send a page elsewhere. */
function inPool (request: string, file: string): string | undefined {
  const relative = /^\.\.?(?:\/|$)/.test(request)
  if (!relative && !browserKeys(file).has(request)) return undefined
  const path = relative ? fileAt(resolve(dirname(file), request)) : asNode(request, dirname(file))
  return path === undefined || !/[\\/]/.test(path) ? undefined : path
}

/**
 * Registers on `build` the Node build of the thread pools, past esbuild's own `browser` field, and answers the step
 * that marks what a pool's own files import: its own files and the packages its `browser` map leaves out of a page. A
 * built-in stays the shim's.
 */
export function registerThreadPools (build: PluginBuild): SourceStep {
  build.onResolve({ filter: THREAD_POOLS }, (args) => {
    const path = asNode(args.path, args.resolveDir)
    return path === undefined ? undefined : { path }
  })
  build.onResolve({ filter: /\?orivon-pool$/ }, (args) => {
    const path = inPool(args.path.slice(0, -POOL_MARK.length), args.importer)
    return path === undefined ? undefined : { path }
  })
  return {
    wants: (_source, file) => IN_THREAD_POOL.test(file),
    apply: async (source, file) => {
      const wanted = literalSpecifiers(source).filter((each) => inPool(each.text, file) !== undefined)
      return wanted.length === 0 ? undefined : marked(source, wanted, POOL_MARK)
    }
  }
}

const ABSENT_NAMESPACE = 'orivon-shim-absent'
/** A package's name, with or without a path inside it: a name never starts with a dot or a slash. */
const PACKAGE_REQUEST = /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/|$)/

/** Whether the package that holds `importer` says it runs without `name`. */
function optionalFor (importer: string, name: string): boolean {
  for (let dir = dirname(importer); dir !== dirname(dir); dir = dirname(dir)) {
    let manifest: { name?: unknown, optionalDependencies?: Record<string, unknown>, peerDependenciesMeta?: Record<string, { optional?: boolean }> }
    try { manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) } catch { continue }
    if (typeof manifest.name !== 'string') continue
    return Object.hasOwn(manifest.optionalDependencies ?? {}, name) || manifest.peerDependenciesMeta?.[name]?.optional === true
  }
  return false
}

/**
 * An optional dependency a package asks for and that is not installed (`piscina`'s `@napi-rs/nice`, behind a
 * `.catch`): a module that throws as Node does where it is required, in place of a build error. `installed` says
 * where a package is, as the plugin finds one.
 */
export function registerAbsentOptional (build: PluginBuild, installed: (name: string, fromDir: string) => string | undefined): BareHook {
  build.onLoad({ filter: /.*/, namespace: ABSENT_NAMESPACE }, (args) => ({
    contents: `throw Object.assign(new Error(${JSON.stringify(`Cannot find module '${args.path}'`)}), { code: 'MODULE_NOT_FOUND' })
`,
    loader: 'js'
  }))
  return (args) => {
    if (args.kind !== 'require-call' && args.kind !== 'dynamic-import') return undefined
    if (!PACKAGE_REQUEST.test(args.path) || !/[\\/]node_modules[\\/]/.test(args.importer)) return undefined
    const name = args.path.split('/').slice(0, args.path.startsWith('@') ? 2 : 1).join('/')
    return installed(name, dirname(args.importer)) === undefined && optionalFor(args.importer, name) ? { path: args.path, namespace: ABSENT_NAMESPACE } : undefined
  }
}
