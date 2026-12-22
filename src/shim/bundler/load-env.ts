// `process.loadEnvFile` needs the `fs` and `util` modules, which a program that calls it need not import: a file of the
// app that names it is given `fs/load-env.ts`, on the line its code starts on. Like the plugin, erasable TypeScript
// with `node:` imports only.

import { readFileSync, realpathSync } from 'node:fs'
import { extname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Loader, PluginBuild } from 'esbuild'

const SHIM_DIR = fileURLToPath(new URL('../', import.meta.url))
const SPECIFIER = 'orivon-node-shim/load-env'
const LOADERS: Readonly<Record<string, Loader>> = { '.js': 'js', '.cjs': 'js', '.mjs': 'js', '.jsx': 'jsx', '.ts': 'ts', '.cts': 'ts', '.mts': 'ts', '.tsx': 'tsx' }
/** A hashbang, then comments and blank space, then a `'use strict'` directive: what an inserted statement comes after. */
const PROLOGUE = /^(?:#![^\n]*\n)?(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:(['"])use strict\1;?)?/
const NAMED = /\bloadEnvFile\b/

export function registerLoadEnv (build: PluginBuild): void {
  const own = `${join(realpathSync(join(SHIM_DIR, '..')))}${sep}`
  build.onResolve({ filter: /^orivon-node-shim\/load-env$/ }, () => ({ path: join(SHIM_DIR, 'fs', 'load-env.ts') }))
  build.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: 'file' }, (args) => {
    const loader = build.initialOptions.loader?.[extname(args.path)] ?? LOADERS[extname(args.path)]
    if (loader === undefined || !Object.values(LOADERS).includes(loader)) return undefined
    const source = readFileSync(args.path, 'utf8')
    // The app's own files only: a package that names it asks for `fs` itself, or meets the missing module at its call.
    if (!NAMED.test(source) || realpathSync(args.path).startsWith(own) || /[\\/]node_modules[\\/]/.test(args.path)) return undefined
    const prologue = PROLOGUE.exec(source)?.[0] ?? ''
    const added = `${/['"]$/.test(prologue) ? ';' : ''}require(${JSON.stringify(SPECIFIER)});`
    return { contents: `${prologue}${added}${source.slice(prologue.length)}`, loader, watchFiles: [args.path] }
  })
}
