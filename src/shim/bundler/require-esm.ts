// `require()` of an ES module answers its export named `'module.exports'` where it has one, else the namespace (Node's
// rule). esbuild always answers the namespace, so `require('mocha')` is not a constructor. The export is either written
// by the module or comes with `export * from` a CommonJS file, whose namespace Node gives that name.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PluginBuild } from 'esbuild'
import { maskSource } from './source-mask.ts'

const NAMESPACE = 'orivon-require-esm'
const MARK = 'orivon-require-esm'

function isEsm (file: string): boolean {
  if (file.endsWith('.mjs')) return true
  if (!file.endsWith('.js')) return false
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) return (JSON.parse(readFileSync(manifest, 'utf8')) as { type?: string }).type === 'module'
    if (dirname(dir) === dir) return false
  }
}

/** Where the `'module.exports'` export of an ES module comes from: the module itself, or a CommonJS file it re-exports. */
async function moduleExportsOf (build: PluginBuild, file: string, seen: Set<string>): Promise<{ own: string } | { commonjs: string } | undefined> {
  seen.add(file)
  const source = readFileSync(file, 'utf8')
  const mask = maskSource(source)
  for (const match of source.matchAll(/\bas\s+(['"])module\.exports\1/g)) {
    if (mask.startsWith('as', match.index)) return { own: file }
  }
  const found: Array<{ own: string } | { commonjs: string }> = []
  for (const match of mask.matchAll(/\bexport\s*\*\s*from\s*(['"])/g)) {
    const start = match.index + match[0].length
    const specifier = source.slice(start, source.indexOf(match[1] as string, start))
    const { path, errors, external, namespace } = await build.resolve(specifier, { kind: 'import-statement', resolveDir: dirname(file), importer: file, pluginData: MARK })
    if (errors.length > 0 || external || namespace !== 'file' || seen.has(path)) continue
    if (isEsm(path)) {
      const nested = await moduleExportsOf(build, path, seen)
      if (nested !== undefined) found.push(nested)
    } else if (/\.c?js$/.test(path)) found.push({ commonjs: path })
  }
  // Two sources of one name make it ambiguous, and an ambiguous name is not exported.
  return found.length === 1 ? found[0] : undefined
}

export function registerRequireEsm (build: PluginBuild): void {
  build.onResolve({ filter: /.*/ }, async (args) => {
    if (args.kind !== 'require-call' || args.pluginData === MARK || args.namespace === NAMESPACE) return undefined
    const resolved = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: MARK })
    if (resolved.errors.length > 0 || resolved.external || resolved.namespace !== 'file' || !isEsm(resolved.path)) return undefined
    const found = await moduleExportsOf(build, resolved.path, new Set())
    // esbuild reads a module's kind from its path, and the wrapper is CommonJS whatever the file it stands for is.
    return found === undefined ? undefined : { path: `${resolved.path}?require.cjs`, namespace: NAMESPACE, pluginData: { ...found, file: resolved.path } }
  })
  build.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => {
    const found = args.pluginData as ({ own: string } | { commonjs: string }) & { file: string }
    const real = JSON.stringify(found.file)
    const contents = 'own' in found
      ? `module.exports = require(${real})['module.exports']\n`
      // The module still runs: the name's value is the CommonJS file's `module.exports`.
      : `require(${real})\nmodule.exports = require(${JSON.stringify(found.commonjs)})\n`
    return { contents, loader: 'js', resolveDir: dirname(found.file) }
  })
}
