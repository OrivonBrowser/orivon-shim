// `require()` of an ES module answers its export named `'module.exports'` where it has one, else the namespace (Node's
// rule). esbuild always answers the namespace, so `require('mocha')` is not a constructor. The export is either written
// by the module or comes with `export * from` a CommonJS file, whose namespace Node gives that name.
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { existsSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import type { OnResolveArgs, OnResolveResult, PluginBuild } from 'esbuild'
import { placeName, rootOf } from './places.ts'
import { fileAt } from './program-platform.ts'
import type { MayReach } from './resolve-cache.ts'
import { literalSpecifiers, marked } from './resolve-filters.ts'
import type { BareHook, Specifier } from './resolve-filters.ts'
import { maskSource } from './source-mask.ts'
import type { SourceStep } from './source-pass.ts'

const NAMESPACE = 'orivon-require-esm'
const MARK = 'orivon-require-esm'
/** Written after a relative specifier that the source pass found to name such a module. */
const WRITTEN_MARK = '?orivon-require-esm'
const BUILTINS = new Set(builtinModules)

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

/** The CommonJS wrapper to give `args`'s `require()` in place of the module, where Node would answer another value. */
async function wrapperFor (build: PluginBuild, request: string, args: OnResolveArgs): Promise<OnResolveResult | undefined> {
  const resolved = await build.resolve(request, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: MARK })
  if (resolved.errors.length > 0 || resolved.external || resolved.namespace !== 'file' || !isEsm(resolved.path)) return undefined
  const found = await moduleExportsOf(build, resolved.path, new Set())
  // esbuild reads a module's kind from its path, and the wrapper is CommonJS whatever the file it stands for is.
  return found === undefined ? undefined : { path: `${placeName(rootOf(build, undefined), resolved.path)}?require.cjs`, namespace: NAMESPACE, pluginData: { ...found, file: resolved.path } }
}

/**
 * Registers the wrapper on `build`, and answers the step that marks the relative `require()` calls which need it. A
 * package name is asked about as it is resolved; a relative path cannot be filtered by what it names, so the source
 * pass reads the file it names and marks the specifier.
 */
export function registerRequireEsm (build: PluginBuild, shimTree: (file: string) => boolean, mayReach: MayReach = () => true): { readonly step: SourceStep, readonly bare: BareHook } {
  // One answer for each folder and name: a package is required from many files of one folder.
  const answers = new Map<string, Promise<OnResolveResult | undefined>>()
  build.onStart(() => { answers.clear() })
  const bare: BareHook = async (args) => {
    if (args.path.startsWith('.') || args.kind !== 'require-call' || args.pluginData === MARK || args.namespace === NAMESPACE || args.path.startsWith('node:') || BUILTINS.has(args.path) || shimTree(args.importer)) return undefined
    // A package none of whose files is an ES module has nothing to wrap, and its folders say so.
    if (!mayReach(args.path, args.importer, args.resolveDir, isEsm)) return undefined
    const key = `${args.namespace}\0${args.resolveDir}\0${args.path}`
    let answer = answers.get(key)
    if (answer === undefined) answers.set(key, answer = wrapperFor(build, args.path, args))
    return await answer
  }
  build.onResolve({ filter: /\?orivon-require-esm$/ }, async (args) => {
    const request = args.path.slice(0, -WRITTEN_MARK.length)
    return await wrapperFor(build, request, args) ?? await build.resolve(request, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: MARK })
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
  const step: SourceStep = {
    wants: (source) => source.includes('require'),
    apply: async (source, file) => {
      const wanted: Specifier[] = []
      for (const each of literalSpecifiers(source)) {
        if (each.kind !== 'require-call' || !/^\.\.?(?:\/|$)/.test(each.text) || each.text.includes('?')) continue
        const path = fileAt(resolve(dirname(file), each.text))
        // A folder with a `main` of its own is left to esbuild to say.
        const target = path ?? (existsSync(resolve(dirname(file), each.text)) ? (await build.resolve(each.text, { kind: 'require-call', resolveDir: dirname(file), importer: file, namespace: 'file', pluginData: MARK })).path : undefined)
        if (target !== undefined && target !== '' && isEsm(target) && await moduleExportsOf(build, target, new Set()) !== undefined) wanted.push(each)
      }
      return wanted.length === 0 ? undefined : marked(source, wanted, WRITTEN_MARK)
    }
  }
  return { step, bare }
}
