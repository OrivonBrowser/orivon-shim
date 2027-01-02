// A package may give Node a CommonJS file and everything else an ES module with no default export: `rxjs`. In Node,
// `import Rx from 'rxjs'` is then the object of all its names; esbuild, building for a page, takes the ES module and
// fails the build. Such an import is given that module with its own namespace as the default, so the bundle still
// holds one copy of the package, whichever way each file imports it.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import type { PluginBuild } from 'esbuild'
import { placeName, rootOf } from './places.ts'
import type { MayReach } from './resolve-cache.ts'
import type { BareHook } from './resolve-filters.ts'
import { maskSource } from './source-mask.ts'

const NAMESPACE = 'orivon-node-default'
const MARK = 'orivon-node-default'
/** What the wrapper imports the module by: no path is written into it, so none has to be spelled as a system spells it. */
const REAL = './orivon-default-real'
const BUILTINS = new Set(builtinModules)

/** The folder's nearest package.json, as parsed. */
function manifestAbove (file: string): { type?: string, exports?: unknown } | undefined {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) return JSON.parse(readFileSync(manifest, 'utf8')) as { type?: string, exports?: unknown }
    if (dirname(dir) === dir) return undefined
  }
}

/** Whether the package the file is in has a `node` condition: its manifest may lie above one that only says `type`. */
function hasNodeCondition (file: string): boolean {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      const { exports } = JSON.parse(readFileSync(manifest, 'utf8')) as { exports?: unknown }
      if (exports !== undefined) return JSON.stringify(exports).includes('"node"')
    }
    if (dirname(dir) === dir || /[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+$/.test(dir)) return false
  }
}

function isEsm (file: string): boolean {
  return file.endsWith('.mjs') || (file.endsWith('.js') && manifestAbove(file)?.type === 'module')
}

/**
 * Whether the file the page's build takes is written as an ES module and exports no default. Its text is what says so:
 * such a build often has `.js` files and no `type`, which Node would read as CommonJS.
 */
function isEsmWithoutDefault (file: string): boolean {
  const mask = maskSource(readFileSync(file, 'utf8'))
  return /^\s*export\b/m.test(mask) && !/\bexport\s+default\b|\bas\s+default\b|\bexport\s*\{[^}]*\bdefault\b(?!\s+as\b)/.test(mask)
}

/** The CommonJS file Node gives the package, where it is one. */
function commonjsInNode (specifier: string, importer: string): boolean {
  try {
    const file = createRequire(importer).resolve(specifier)
    return /\.c?js$/.test(file) && !isEsm(file)
  } catch {
    return false
  }
}

/**
 * Whether one of the plugin's own steps is asking where a request goes, each with a mark of its own (`orivon-…`). Its answer
 * is a file, and a step that asked back would be asked again without end.
 */
function isOwnQuestion (pluginData: unknown): boolean {
  return typeof pluginData === 'string' && pluginData.startsWith('orivon-')
}

export function registerNodeDefaultExport (build: PluginBuild, mayReach: MayReach = () => true): BareHook {
  const bare: BareHook = async (args) => {
    if (/^[./]/.test(args.path) || (args.kind !== 'import-statement' && args.kind !== 'dynamic-import') || isOwnQuestion(args.pluginData) || args.importer === '' || args.path.startsWith('node:') || BUILTINS.has(args.path)) return undefined
    // Only a package with a `node` condition can need the wrapper, and its manifest says so.
    if (!mayReach(args.path, args.importer, args.resolveDir, (file) => /\.m?js$/.test(file) && hasNodeCondition(file))) return undefined
    const resolved = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: MARK })
    if (resolved.errors.length > 0 || resolved.external || resolved.namespace !== 'file' || !/\.m?js$/.test(resolved.path)) return undefined
    if (!hasNodeCondition(resolved.path) || !isEsmWithoutDefault(resolved.path) || !commonjsInNode(args.path, args.importer)) return undefined
    // A bundle names each module by its path, so this one is given the file's place (places.ts).
    const named = placeName(rootOf(build, undefined), resolved.path)
    return { path: `${named}?default.mjs`, namespace: NAMESPACE, pluginData: resolved.path, sideEffects: resolved.sideEffects }
  }
  build.onResolve({ filter: /^\.\/orivon-default-real$/, namespace: NAMESPACE }, (args) => ({ path: args.pluginData as string, namespace: 'file' }))
  build.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => {
    const file = args.pluginData as string
    const real = JSON.stringify(REAL)
    return { contents: `import * as namespace from ${real}\nexport * from ${real}\nexport default namespace\n`, loader: 'js', resolveDir: dirname(file), pluginData: file }
  })
  return bare
}
