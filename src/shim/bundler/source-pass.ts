// The one pass the plugin makes over an app's own source files and the packages it installed. esbuild lets the first
// `onLoad` that answers for a file have it, so two passes over the same files cannot both register one: each change to
// a source is a step of this pass. Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname } from 'node:path'
import type { Node, Program } from 'acorn'
import type { Loader, OnLoadResult, PluginBuild } from 'esbuild'

/** What a step answers when it changes more than the text: a step that had to compile a file to JavaScript says so, and what comes after it reads `js`. */
export interface StepResult { readonly contents: string, readonly loader: Loader }

/**
 * One change to a file's text. `wants` is a plain text test, so most files pay one read and no more. `apply` answers
 * the new text (with its loader, where that changes) or undefined to leave it, and keeps the line count: what it adds
 * goes on a line the file already has. A step is given the text and the loader as the steps before it left them.
 */
export interface SourceStep {
  readonly wants: (source: string, file: string) => boolean
  readonly apply: (source: string, file: string, loader: Loader) => Promise<string | StepResult | undefined>
}

const SOURCE_LOADERS: Readonly<Record<string, Loader>> = { '.js': 'js', '.cjs': 'js', '.mjs': 'js', '.jsx': 'jsx', '.ts': 'ts', '.cts': 'ts', '.mts': 'ts', '.tsx': 'tsx' }

/** A hashbang, then comments and blank space, then a `'use strict'` directive: what code added on a file's first statement must come after for the directive to stay one. */
const PROLOGUE = /^(?:#![^\n]*\n)?(?:\s|\/\/[^\n]*\n|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)*(?:(['"])use strict\1;?)?/

/** `source` with `code` placed after its prologue, on the line the module's code starts on, so no line of the file moves. */
export function afterPrologue (source: string, code: string): string {
  const prologue = PROLOGUE.exec(source)?.[0] ?? ''
  return `${prologue}${/['"]$/.test(prologue) ? ';' : ''}${code}${source.slice(prologue.length)}`
}

/**
 * acorn, for a step that has to parse. The plugin imports only `node:` modules, so it is loaded when first asked for,
 * from the directory of the plugin, where Node finds the shim's packages.
 */
export function loadAcorn (): typeof import('acorn') {
  return createRequire(import.meta.url)('acorn')
}

export type AnyNode = Node & Record<string, any>

/**
 * `source` read as JavaScript, as an ES module or else as a script, which may `return`; undefined when it is neither,
 * which is what a step leaves to esbuild to report.
 */
export function parseJavaScript (source: string): (Program & AnyNode) | undefined {
  const { parse } = loadAcorn()
  for (const sourceType of ['module', 'script'] as const) {
    try {
      return parse(source, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: sourceType === 'script' }) as Program & AnyNode
    } catch {}
  }
  return undefined
}

/** `node` and everything under it, each once. It keeps its own stack: a minified file nests deeper than a call stack. */
export function * nodesOf (node: AnyNode): Generator<AnyNode> {
  const stack: AnyNode[] = [node]
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    yield next
    for (const key in next) {
      const value = next[key] as unknown
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== null && typeof item === 'object' && typeof (item as AnyNode).type === 'string') stack.push(item as AnyNode)
      }
    }
  }
}

/**
 * TypeScript or JSX as the JavaScript esbuild makes of it, for a step that has to parse the file. A build of the one
 * file reads its `tsconfig.json` as the app's build does, which a transform of the text alone does not; its entry is
 * left to esbuild's own resolver, which is what finds that file. The source map
 * stays in the text, so the app's build names the lines the author wrote.
 */
export async function toJavaScript (build: PluginBuild, source: string, file: string, loader: Loader): Promise<string> {
  const { absWorkingDir, tsconfig, tsconfigRaw, jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects } = build.initialOptions
  const given = { absWorkingDir, tsconfig, tsconfigRaw, jsxFactory, jsxFragment, jsxImportSource, jsxDev, jsxSideEffects, jsx: jsx === 'preserve' ? 'automatic' as const : jsx }
  const built = await build.esbuild.build({
    ...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)),
    entryPoints: [file], outdir: dirname(file), bundle: false, write: false, sourcemap: 'inline', logLevel: 'silent',
    plugins: [{ name: 'given-source', setup: (one) => { one.onLoad({ filter: /.*/ }, () => ({ contents: source, loader })) } }]
  })
  return built.outputFiles[0]?.text ?? source
}

/**
 * Registers one `onLoad` that runs `steps`, in order, over every JavaScript and TypeScript file but this package's own
 * (`packageSources`, the real path of its `src/` with a trailing separator), which have an `onLoad` of their own. A
 * file no step changes is left to esbuild.
 */
export function registerSourcePass (build: PluginBuild, packageSources: string, steps: readonly SourceStep[]): void {
  if (steps.length === 0) return
  build.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: 'file' }, async (args): Promise<OnLoadResult | undefined> => {
    const extension = extname(args.path)
    const first = build.initialOptions.loader?.[extension] ?? SOURCE_LOADERS[extension]
    if (first === undefined || !Object.values(SOURCE_LOADERS).includes(first)) return undefined
    let loader = first
    const source = readFileSync(args.path, 'utf8')
    let contents = source
    let own: boolean | undefined
    for (const step of steps) {
      if (!step.wants(contents, args.path)) continue
      own ??= realpathSync(args.path).startsWith(packageSources)
      if (own) return undefined
      const changed = await step.apply(contents, args.path, loader)
      if (typeof changed === 'string') contents = changed
      else if (changed !== undefined) ({ contents, loader } = changed)
    }
    return contents === source && loader === first ? undefined : { contents, loader, watchFiles: [args.path] }
  })
}
