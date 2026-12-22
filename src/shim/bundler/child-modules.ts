// `fork` of a file the build can read: the plugin bundles it for a child, beside the main output, and leaves in the
// calling file an entry that says where it is served, under the path the program computes (a literal against the
// working folder, `__dirname` or `import.meta.dirname` joins, `require.resolve`, `new URL(..., import.meta.url)`, or a
// constant holding one of these). A path made only as the program runs is served only where the `forks` option names
// its file. Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import type { BuildOptions, PluginBuild } from 'esbuild'
import type { ShimPluginOptions } from './esbuild-plugin.ts'
import { fileAt } from './program-platform.ts'
import { maskSource } from './source-mask.ts'
import { afterPrologue } from './source-pass.ts'
import type { SourceStep } from './source-pass.ts'

/** The folder of the output that holds the child bundles. */
export const CHILD_FOLDER = 'orivon-child'

const CALL = /(?<![\w$.]|function\s)fork\s*\(\s*|\b(?:child_process|childProcess|cp)\s*\.\s*fork\s*\(\s*/g
/** `spawn` and `execFile` of Node itself, whose script is the first entry of the argument list: up to its `[`. */
const NODE_CALL = /(?<![\w$]|function\s)(?:spawn|spawnSync|execFile|execFileSync)\s*\(\s*(?:(?:[A-Za-z_$][\w$]*\s*\.\s*)*execPath|'node'|"node")\s*,\s*\[\s*/g
const LITERAL = String.raw`(?:'[^'\\\n]*'|"[^"\\\n]*"|` + '`[^`\\\\$\\n]*`' + ')'
const DIR = String.raw`(?:__dirname|import\.meta\.dirname)`
const FORMS: ReadonlyArray<{ pattern: RegExp, at: (parts: string[], folder: string, root: string) => string, replaced?: true }> = [
  // './child.js' and 'child.js': against the working folder, which is the app's root.
  { pattern: new RegExp(`^(${LITERAL})$`), at: ([name], _folder, root) => resolve(root, name as string) },
  // join(__dirname, 'a', 'b.js'), path.resolve(import.meta.dirname, '../b.js')
  { pattern: new RegExp(`^(?:path\\s*\\.\\s*)?(?:join|resolve)\\s*\\(\\s*${DIR}\\s*,\\s*(${LITERAL}(?:\\s*,\\s*${LITERAL})*)\\s*,?\\s*\\)$`), at: ([list], folder) => join(folder, ...(list as string).split('\u0000')) },
  // __dirname + '/b.js' and `${__dirname}/b.js`
  { pattern: new RegExp(`^${DIR}\\s*\\+\\s*(${LITERAL})$`), at: ([name], folder) => join(folder, name as string) },
  { pattern: new RegExp(`^\`\\$\\{${DIR}\\}([^\`$]*)\`$`), at: ([name], folder) => join(folder, name as string) },
  // require.resolve('./b'), new URL('./b.js', import.meta.url), and fileURLToPath of it
  { pattern: new RegExp(`^require\\s*\\.\\s*resolve\\s*\\(\\s*(${LITERAL})\\s*\\)$`), at: ([name], folder) => resolve(folder, name as string), replaced: true },
  { pattern: new RegExp(`^(?:fileURLToPath\\s*\\(\\s*)?new\\s+URL\\s*\\(\\s*(${LITERAL})\\s*,\\s*import\\.meta\\.url\\s*\\)\\s*\\)?$`), at: ([name], folder) => resolve(folder, name as string), replaced: true }
]

/** The text of the first argument of a call whose `(` has just been passed at `from`. */
function argument (source: string, mask: string, from: number): string {
  let depth = 0
  for (let at = from; at < mask.length; at++) {
    const char = mask[at] as string
    if ('([{'.includes(char)) depth++
    else if (')]}'.includes(char)) { if (depth === 0) return source.slice(from, at).trim(); depth-- } else if (char === ',' && depth === 0) return source.slice(from, at).trim()
  }
  return ''
}

/** What `expression` of a constant in `source` is, where it names one. */
function constant (source: string, mask: string, name: string): string | undefined {
  const found = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]*)?=\\s*`).exec(mask)
  if (found === null) return undefined
  const from = found.index + found[0].length
  const end = source.indexOf('\n', from)
  return source.slice(from, end === -1 ? undefined : end).replace(/;\s*$/, '').trim()
}

export interface ForkTarget {
  /** The path the program computes, under `root` on disk. */
  readonly path: string
  /** The argument's place in the source, where it has no value at run time and the path is to be written in it. */
  readonly span?: readonly [number, number]
}

/** The files the `fork` calls of `source` name. */
export function forkTargets (source: string, folder: string, root: string): ForkTarget[] {
  const mask = maskSource(source)
  // A package may be handed `child_process` by another of its files, and then only the call says so.
  const forks = /\bchild_process\b/.test(source)
  const found: ForkTarget[] = []
  // The mask blanks strings, so `'node'` is matched in the source and checked to be code.
  const spawned = [...source.matchAll(NODE_CALL)].filter((call) => mask[call.index] === source[call.index])
  for (const call of [...(forks ? mask.matchAll(CALL) : []), ...spawned]) {
    const from = call.index + call[0].length
    const written = argument(source, mask, from)
    let text = written
    if (/^[\w$]+$/.test(text)) text = constant(source, mask, text) ?? text
    for (const form of FORMS) {
      const match = form.pattern.exec(text)
      if (match === null) continue
      const list = [...(match[1] as string).matchAll(new RegExp(LITERAL, 'g'))].map((part) => part[0].slice(1, -1))
      const path = form.at(list.length === 0 ? [match[1] as string] : [list.join('\u0000')], folder, root)
      const at = source.indexOf(written, from)
      found.push(form.replaced === true ? { path, span: [at, at + written.length] } : { path })
      break
    }
  }
  return found
}

interface Child { readonly path: string, readonly file: string }

/** The address, below the main output, that the child bundle of the file the program names `path` is written to. */
function outputName (path: string, root: string): string {
  return `${CHILD_FOLDER}/${relative(root, path).replaceAll('\\', '/').replace(/(?:^|\/)\.\.(?=\/)/g, '/up').replace(/^\//, '').replace(/\.[cm]?[jt]sx?$/, '')}.mjs`
}

export interface ChildModules {
  readonly step: SourceStep
}

/**
 * Registers the building of the children on `build`, and answers the step that finds them. `plugin` makes the plugin
 * each child is built with, which finds that child's own forks. `signals` is the file that tells the parent which
 * signals a child listens for (child-signals-install.ts): every child bundle runs it, whatever it imports, since the
 * runtime of a child host may have no such half of its own.
 */
export function registerChildModules (build: PluginBuild, options: ShimPluginOptions, virtualRoot: string, signals: string, plugin: (options: ShimPluginOptions) => BuildOptions['plugins']): ChildModules {
  const given = resolve(options.appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd())
  let root = given
  try { root = realpathSync(given) } catch {}
  const children = new Map<string, Child>()
  const listed = (options.forks || []).map((name) => resolve(root, name))
  const add = (path: string): Child | undefined => {
    const file = fileAt(path)
    if (file === undefined || !/\.[cm]?[jt]sx?$/.test(file)) return undefined
    const child = { path, file }
    children.set(path, child)
    return child
  }
  // A file above the app's folder is placed as `__dirname` places it (plugin-options.ts).
  const served = (path: string): string => JSON.stringify(`${virtualRoot}/${relative(root, path).split(/[\\/]/).filter((part) => part !== '..').join('/')}`)
  const esm = build.initialOptions.format === 'esm'
  const base = esm ? 'import.meta.url' : '(globalThis.document?.currentScript?.src||globalThis.location?.href)'
  const entries = (paths: readonly string[]): string => paths.map((path) => `(globalThis[Symbol.for("orivon.shim.served")]??=new Map()).set(${served(path)},new URL(${JSON.stringify(`./${outputName(path, root)}`)},${base}).href);`).join('')

  build.onStart(() => {
    children.clear()
    for (const path of listed) add(path)
  })
  build.onEnd(async (result) => {
    if (result.errors.length > 0) return
    const { outdir, outfile, absWorkingDir } = build.initialOptions
    const folder = outdir ?? (outfile === undefined ? undefined : dirname(outfile))
    if (folder === undefined) return
    const into = resolve(absWorkingDir ?? process.cwd(), folder)
    for (const child of children.values()) {
      const name = outputName(child.path, root)
      const { entryPoints: _entries, stdin: _stdin, outdir: _outdir, outfile: _outfile, inject: _inject, plugins: _plugins, metafile: _metafile, splitting: _splitting, ...shared } = build.initialOptions
      const { children: _children, forks: _forks, ...each } = options
      const settings = { ...shared, entryPoints: [child.file], outfile: join(into, name), bundle: true, format: 'esm', inject: [signals], plugins: plugin({ ...each, builds: 'node' }) } as BuildOptions
      const built = await build.esbuild.build(settings)
      result.warnings.push(...built.warnings)
      if (built.outputFiles !== undefined) result.outputFiles?.push(...built.outputFiles)
      options.children?.push({ name, path: join(into, name) })
    }
  })
  const skips = options.forks === false
  return {
    step: {
      wants: (source) => !skips && (/\bfork\s*\(/.test(source) || /\b(?:spawn|execFile)(?:Sync)?\s*\(/.test(source)),
      apply: async (source, file) => {
        const found = forkTargets(source, dirname(file), root).filter(({ path }) => add(path) !== undefined)
        const all = [...new Set([...found.map(({ path }) => path), ...listed])]
        if (all.length === 0) return undefined
        let text = source
        // From the last, so that the earlier places stay where they are.
        for (const { path, span } of [...found].reverse()) {
          if (span !== undefined) text = `${text.slice(0, span[0])}${served(path)}${text.slice(span[1])}`
        }
        return afterPrologue(text, entries(all))
      }
    }
  }
}
