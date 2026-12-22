// The script of a thread or a child that the build can read: the plugin bundles it beside the main output, and leaves
// in the calling file an entry that says where it is served, under the path the program computes (a literal against the
// working folder, `__dirname` or `import.meta.dirname` joins, `require.resolve`, `new URL(..., import.meta.url)`, a
// constant holding one of these, or a pino transport's `target`, written in full, in shorthand or as a condition). A path made only as the program runs is served only
// where the `forks` option names its file. Like the plugin, this file is erasable TypeScript that imports only `node:`
// modules.

import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, posix, relative, resolve } from 'node:path'
import type { BuildOptions, Plugin, PluginBuild } from 'esbuild'
import type { ShimPluginOptions } from './esbuild-plugin.ts'
import { fileAt } from './program-platform.ts'
import { maskSource } from './source-mask.ts'
import { afterPrologue } from './source-pass.ts'
import type { SourceStep } from './source-pass.ts'

/** The folder of the output that holds the child bundles. */
export const CHILD_FOLDER = 'orivon-child'

const CALL = /(?<![\w$.]|function\s)fork\s*\(\s*|\b(?:child_process|childProcess|cp)\s*\.\s*fork\s*\(\s*/g
/** `new Worker(`, where the file asks for `worker_threads` or the `threads` package: elsewhere `Worker` is the page's own. */
const WORKER_CALL = /\bnew\s+(?:[A-Za-z_$][\w$]*\s*\.\s*)?Worker\s*\(\s*/g
/** `spawn` and `execFile` of Node itself, whose script is the first entry of the argument list: up to its `[`. */
const NODE_CALL = /(?<![\w$]|function\s)(?:spawn|spawnSync|execFile|execFileSync)\s*\(\s*(?:(?:[A-Za-z_$][\w$]*\s*\.\s*)*execPath|'node'|"node")\s*,\s*\[\s*/g
const LITERAL = String.raw`(?:'[^'\\\n]*'|"[^"\\\n]*"|` + '`[^`\\\\$\\n]*`' + ')'
const RELATIVE_LITERAL = String.raw`(?:'\.\.?\/[^'\\\n]*'|"\.\.?\/[^"\\\n]*")`
const JOIN = String.raw`(?:\(\s*0\s*,\s*[\w$]+\s*\.\s*(?:join|resolve)\s*\)|(?<![\w$.])(?:[\w$]+\s*\.\s*)?(?:join|resolve))`
/** `import.meta.url` as written, or as the step before this one leaves it (program-identity.ts). */
const META_URL = String.raw`(?:(?:import\s*\.\s*meta|__orivonImportMeta)\s*\.\s*url|\(\s*"file:\/\/\/[^"\n]*"\s*\)|"file:\/\/\/[^"\n]*")`
const DIR = String.raw`(?:__dirname|import\.meta\.dirname|(?:path\s*\.\s*)?dirname\s*\(\s*fileURLToPath\s*\(\s*(?:import\.meta|__orivonImportMeta)\.url\s*\)\s*\))`

interface Place { readonly folder: string, readonly root: string, readonly file: string }
interface Form {
  readonly pattern: string
  readonly at: (parts: string[], place: Place) => string | undefined
  /** `path`: the text has no value at run time, so the served path takes its place. `url`: the same, as a `file:` URL. */
  readonly replaced?: 'path' | 'url'
}

/** The forms that say on their own where their file is, so they are read anywhere in a file that runs threads or children. */
const ANYWHERE: readonly Form[] = [
  // join(__dirname, 'a', 'b.js'), path.resolve(import.meta.dirname, '../b.js')
  { pattern: `${JOIN}\\s*\\(\\s*${DIR}\\s*,\\s*(${LITERAL}(?:\\s*,\\s*${LITERAL})*)\\s*,?\\s*\\)`, at: (parts, { folder }) => join(folder, ...parts) },
  // __dirname + '/b.js' and `${__dirname}/b.js`
  { pattern: `${DIR}\\s*\\+\\s*(${LITERAL})`, at: ([name], { folder }) => join(folder, name as string) },
  { pattern: `\`\\$\\{${DIR}\\}([^\`$]*)\``, at: ([name], { folder }) => join(folder, name as string) },
  // require.resolve('./b'), new URL('./b.js', import.meta.url), and fileURLToPath of it
  { pattern: `require\\s*\\.\\s*resolve\\s*\\(\\s*(${RELATIVE_LITERAL})\\s*\\)`, at: ([name], { folder }) => resolve(folder, name as string), replaced: 'path' },
  { pattern: `new\\s+URL\\s*\\(\\s*(${LITERAL})\\s*,\\s*${META_URL}\\s*\\)`, at: ([name], { folder }) => resolve(folder, name as string), replaced: 'url' },
  // fileURLToPath(import.meta.url + '/../b.js')
  { pattern: `fileURLToPath\\s*\\(\\s*${META_URL}\\s*\\+\\s*(${LITERAL})\\s*\\)`, at: ([name], { file }) => join(file, name as string), replaced: 'path' }
]

/** The forms that name a file only as the script of a `fork`, a `Worker` or a `node` command. */
const AS_ARGUMENT: readonly Form[] = [
  ...ANYWHERE.slice(0, 3),
  // './child.js' and 'child.js': against the working folder, which is the app's root.
  { pattern: `(${LITERAL})`, at: ([name], { root }) => resolve(root, name as string) },
  { pattern: `(?:path\\s*\\.\\s*)?resolve\\s*\\(\\s*(${LITERAL})\\s*\\)`, at: ([name], { root }) => resolve(root, name as string), replaced: 'path' },
  { pattern: '__filename', at: (_parts, { file }) => file },
  { pattern: `require\\s*\\.\\s*resolve\\s*\\(\\s*(${LITERAL})\\s*\\)`, at: ([name], { folder }) => resolve(folder, name as string), replaced: 'path' },
  { pattern: `(?:fileURLToPath\\s*\\(\\s*)?new\\s+URL\\s*\\(\\s*(${LITERAL})\\s*,\\s*${META_URL}\\s*\\)\\s*\\)?`, at: ([name], { folder }) => resolve(folder, name as string), replaced: 'path' }
]

/** A file that may start a thread or a child, or name the script of one for a package that does. */
const THREADED = /worker|thread|child_process|piscina|tinypool|synckit/i
/** A file that uses pino, whose `target: 'name'` is the module a logging transport runs in its thread. */
const PINO = /['"]pino['"]/
/** The key `target`, bare or quoted. */
const TARGET_KEY = /(?<![\w$.])(['"]?)target\1\s*:\s*/g
/** `target` in shorthand, `{ target }`. */
const TARGET_SHORTHAND = /(?<![\w$.'"`])target(?=\s*[,}])/g
/** A value that can be read: a string, a template with nothing in it, or the name of a constant holding one. */
const VALUE = /^(?:'[^'\n]*'|"[^"\n]*"|`[^`$\\\n]*`|[A-Za-z_$][\w$]*(?=\s*[,})]))/
/** A side of a condition that can be read, or one that names nothing. */
const BRANCH = /^(?:'[^'\n]*'|"[^"\n]*"|`[^`$\\\n]*`|undefined|null)/
/** A condition up to its `?`, in the masked text. */
const CONDITION = /^[^,{}?\n]+\?\s*/

interface Written { readonly text: string, readonly at: number, readonly prefix?: string }

/** Whether the `{` around `at` opens an object that is a value, not a pattern that takes `target` out of one. */
function inObjectValue (mask: string, at: number): boolean {
  const closing = (from: number, step: 1 | -1, open: string, close: string): number => {
    let depth = 0
    for (let next = from; next >= 0 && next < mask.length; next += step) {
      const char = mask[next] as string
      if (open.includes(char)) depth++
      else if (close.includes(char)) { if (depth === 0) return next; depth-- }
    }
    return -1
  }
  const open = closing(at - 1, -1, ')]}', '([{')
  const end = closing(at, 1, '([{', ')]}')
  if (mask[open] !== '{' || mask[end] !== '}') return false
  if (!/(?:[(:[=,?]|\breturn)\s*$/.test(mask.slice(0, open))) return false
  const after = mask.slice(end + 1)
  if (/^\s*(?:=(?!=)|:)/.test(after) && !/(?:\?)\s*$/.test(mask.slice(0, open))) return false
  const outer = closing(end + 1, 1, '([{', ')]}')
  return !(mask[outer] === ')' && /^\s*(?:=>|\{|:)/.test(mask.slice(outer + 1)))
}

/** Each place `source` gives a logging transport its `target`, with what is written there. */
function transportTargets (source: string, mask: string): Written[] {
  const found: Written[] = []
  const isCode = (at: number): boolean => mask[at] === source[at]
  for (const match of source.matchAll(TARGET_KEY)) {
    if (!isCode(match.index)) continue
    let at = match.index + match[0].length
    const condition = CONDITION.exec(mask.slice(at))
    if (condition === null) {
      const text = VALUE.exec(source.slice(at))?.[0]
      if (text !== undefined) found.push({ text, at })
      continue
    }
    at += condition[0].length
    const first = BRANCH.exec(source.slice(at))?.[0]
    if (first === undefined) continue
    found.push({ text: first, at })
    const colon = /^\s*:\s*/.exec(mask.slice(at + first.length))
    if (colon === null) continue
    at += first.length + colon[0].length
    const second = BRANCH.exec(source.slice(at))?.[0]
    if (second !== undefined) found.push({ text: second, at })
  }
  for (const match of mask.matchAll(TARGET_SHORTHAND)) {
    if (inObjectValue(mask, match.index)) found.push({ text: 'target', at: match.index, prefix: 'target: ' })
  }
  return found.filter(({ text }) => text !== 'undefined' && text !== 'null')
}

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
  const found = new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/[\\$]/g, '\\$&')}\\s*(?::[^=\\n]*)?=\\s*`).exec(mask)
  if (found === null) return undefined
  const from = found.index + found[0].length
  const end = source.indexOf('\n', from)
  return source.slice(from, end === -1 ? undefined : end).replace(/;\s*$/, '').trim()
}

export interface ForkTarget {
  /** The path the program computes, under `root` on disk. */
  readonly path: string
  /** The argument's place in the source, where it has no value at run time. */
  readonly span?: readonly [number, number]
  /** What is written there: the served path, or the same as a `file:` URL. */
  readonly as?: 'path' | 'url'
  /** Written before the served path: the key of a shorthand property. */
  readonly prefix?: string
  /** Read from an expression that no call was seen to run: a file that does not bundle is left out with a warning. */
  readonly guessed?: true
  /** Loaded by name from inside a thread, so every child holds it, as it does a script of the program's own. */
  readonly held?: true
}

function read (form: Form, match: RegExpExecArray, place: Place): string | undefined {
  const list = [...(match[1] ?? '').matchAll(new RegExp(LITERAL, 'g'))].map((part) => part[0].slice(1, -1))
  return form.at(list, place)
}

/** The files `source`, the text of `file`, names as the script of a thread or a child. */
export function forkTargets (source: string, file: string, root: string): ForkTarget[] {
  const mask = maskSource(source)
  const place = { folder: dirname(file), root, file }
  const isCode = (at: number): boolean => mask[at] === source[at]
  // A package may be handed `child_process` by another of its files, and then only the call says so.
  const forks = /\bchild_process\b/.test(source)
  const threads = /['"](?:node:)?worker_threads['"]/.test(source)
  // The `threads` package reads `new Worker('./x')` against the folder of the file that writes it.
  const fromFolder = /['"]threads(?:\/[\w./-]+)?['"]/.test(source)
  const found: ForkTarget[] = []
  const taken: Array<readonly [number, number]> = []
  // The mask blanks strings, so `'node'` is matched in the source and checked to be code.
  const spawned = [...source.matchAll(NODE_CALL)].filter((call) => isCode(call.index))
  const workers = threads || fromFolder ? [...mask.matchAll(WORKER_CALL)] : []
  for (const call of [...(forks ? mask.matchAll(CALL) : []), ...workers, ...spawned]) {
    const from = call.index + call[0].length
    const written = argument(source, mask, from)
    let text = written
    if (/^[\w$]+$/.test(text) && text !== '__filename') text = constant(source, mask, text) ?? text
    for (const form of AS_ARGUMENT) {
      const match = new RegExp(`^(?:${form.pattern})$`).exec(text)
      if (match === null) continue
      const relative = fromFolder && /^['"`]\./.test(text)
      const path = relative ? resolve(place.folder, text.slice(1, -1)) : read(form, match, place)
      if (path === undefined) break
      const at = source.indexOf(written, from)
      const replaced = relative ? 'path' : form.replaced
      taken.push([at, at + written.length])
      found.push(replaced === undefined ? { path } : { path, span: [at, at + written.length], as: replaced })
      break
    }
  }
  const logs = PINO.test(source) || /[\\/]node_modules[\\/]pino[\\/]/.test(file)
  if (logs) {
    for (const { text: written, at, prefix } of transportTargets(source, mask)) {
      const quoted = /^['"`]/.test(written)
      const text = quoted ? written : constant(source, mask, written)
      const name = text === undefined ? undefined : /^(['"`])((?:@[\w.-]+\/)?[\w.-]+(?:\/[\w./-]+)?)\1$/.exec(text)?.[2]
      if (name === undefined) continue
      let path: string
      try { path = createRequire(file).resolve(name) } catch { continue }
      // `pino/file` is pino's own, which pino maps to its file itself.
      found.push(name.startsWith('pino/') ? { path, guessed: true, held: true } : { path, span: [at, at + written.length], as: 'path', ...(prefix === undefined ? {} : { prefix }), guessed: true, held: true })
    }
  }
  // A transport of the app's own is named by its path, in a file that says nothing of threads.
  if (!logs && !THREADED.test(source)) return found
  for (const form of ANYWHERE) {
    for (const match of source.matchAll(new RegExp(form.pattern, 'g'))) {
      const start = match.index
      const end = start + match[0].length
      if (!isCode(start) && source[start] !== '`') continue
      if (taken.some(([a, b]) => start < b && end > a)) continue
      const path = read(form, match, place)
      if (path === undefined) continue
      taken.push([start, end])
      // What pino's files and a file using pino name this way is loaded by path inside the transport's thread.
      const held = logs ? { held: true as const } : {}
      found.push(form.replaced === undefined ? { path, guessed: true, ...held } : { path, span: [start, end], as: form.replaced, guessed: true, ...held })
    }
  }
  return found
}

interface Child { readonly path: string, readonly file: string, guessed: boolean, held?: boolean }

/** A file the `forks` option names: a path below the app's folder, or a file of a package as `require` finds it from there. */
function listedFile (name: string, root: string): string {
  const path = resolve(root, name)
  if (fileAt(path) !== undefined || /^\.{0,2}\//.test(name)) return path
  try { return createRequire(join(root, 'package.json')).resolve(name) } catch { return path }
}

/** Where a bundle is, asked for through a module of its own: `import.meta` in a CommonJS file would make esbuild read it as an ES module. */
const BASE = 'orivon-output-address'

/** The address, below the main output, that the child bundle of the file the program names `path` is written to. */
function outputName (path: string, root: string): string {
  return `${CHILD_FOLDER}/${relative(root, path).replaceAll('\\', '/').replace(/(?:^|\/)\.\.(?=\/)/g, '/up').replace(/^\//, '').replace(/\.[cm]?[jt]sx?$/, '')}.mjs`
}

const DATA = 'orivon-child-data'

export interface ChildModules {
  readonly step: SourceStep
}

/**
 * Registers the building of the children on `build`, and answers the step that finds them. `plugin` makes the plugin
 * each child is built with, which finds that child's own forks. `signals` is the file that tells the parent which
 * signals a child listens for (child-signals-install.ts): every child bundle runs it, whatever it imports, since the
 * runtime of a child host may have no such half of its own. Every child also holds, unrun, each other script found by
 * then, under the path the program names: a pool's worker loads the program's handler by that path, with `require` or
 * `import()`, and a page has no file to read it from.
 */
export function registerChildModules (build: PluginBuild, options: ShimPluginOptions, virtualRoot: string, signals: string, plugin: (options: ShimPluginOptions) => BuildOptions['plugins']): ChildModules {
  const given = resolve(options.appRoot ?? build.initialOptions.absWorkingDir ?? process.cwd())
  let root = given
  try { root = realpathSync(given) } catch {}
  const shared = options.shared
  const children = shared?.found ?? new Map<string, Child>()
  const from = shared?.from ?? ''
  const listed = (options.forks || []).map((name) => listedFile(name, root))
  const add = (path: string, guessed = false, held = false): Child | undefined => {
    const file = fileAt(path)
    if (file === undefined || !/\.[cm]?[jt]sx?$/.test(file)) return undefined
    const known = children.get(path)
    const child = known ?? { path, file, guessed }
    if (!guessed) child.guessed = false
    if (held) child.held = true
    children.set(path, child)
    return child
  }
  // A file above the app's folder is placed as `__dirname` places it (plugin-options.ts).
  const servedPath = (path: string): string => `${virtualRoot}/${relative(root, path).split(/[\\/]/).filter((part) => part !== '..').join('/')}`
  const served = (path: string): string => JSON.stringify(servedPath(path))
  const esm = build.initialOptions.format === 'esm'
  const base = esm ? `require("${BASE}").address` : '(globalThis.document?.currentScript?.src||globalThis.location?.href)'
  const address = (path: string): string => {
    const name = posix.relative(posix.dirname(from), outputName(path, root))
    return `new URL(${JSON.stringify(name.startsWith('.') ? name : `./${name}`)},${base}).href`
  }
  const entries = (paths: readonly string[]): string => paths.map((path) => `(globalThis[Symbol.for("orivon.shim.served")]??=new Map()).set(${served(path)},${address(path)});`).join('')

  /** The module each child runs first: the scripts found so far, held unrun. */
  const data = (own: string): Plugin => ({
    name: DATA,
    setup (child) {
      child.onResolve({ filter: new RegExp(`^${DATA}$`) }, () => ({ path: DATA, namespace: DATA }))
      child.onLoad({ filter: /.*/, namespace: DATA }, () => {
        const others = [...children.values()].filter((one) => one.path !== own && (!one.guessed || one.held === true || !/[\\/]node_modules[\\/]/.test(one.path)))
        const lines = others.map((one) => `hold(${served(one.path)}, () => require(${JSON.stringify(one.file)}))`)
        const contents = lines.length === 0 ? '' : [
          // `require()` of the path answers it (polyfills/bundle-require.ts), and `import()` of it reads the map.
          "import { bundleRequire } from 'orivon-node-shim/bundle-require'",
          'const held = (globalThis[Symbol.for("orivon.module.bundled")] ??= new Map())',
          `const { known } = bundleRequire(${JSON.stringify(`${virtualRoot}/index.js`)})`,
          'const hold = (path, take) => { held.set(path, take); known(path, take) }',
          ...lines
        ].join('\n')
        return { contents, loader: 'js', resolveDir: root }
      })
    }
  })

  build.onResolve({ filter: new RegExp(`^${BASE}$`) }, () => ({ path: BASE, namespace: BASE }))
  build.onLoad({ filter: /.*/, namespace: BASE }, () => ({ contents: 'export const address = import.meta.url\n', loader: 'js' }))
  build.onStart(() => {
    if (shared === undefined) children.clear()
    for (const path of listed) add(path)
  })
  build.onEnd(async (result) => {
    if (result.errors.length > 0 || shared !== undefined) return
    const { outdir, outfile, absWorkingDir } = build.initialOptions
    const folder = outdir ?? (outfile === undefined ? undefined : dirname(outfile))
    if (folder === undefined) return
    const into = resolve(absWorkingDir ?? process.cwd(), folder)
    // A child's build adds what it finds to the map, and the loop reaches it.
    for (const child of children.values()) {
      const name = outputName(child.path, root)
      const { entryPoints: _entries, stdin: _stdin, outdir: _outdir, outfile: _outfile, inject: _inject, plugins: _plugins, metafile: _metafile, splitting: _splitting, ...inherited } = build.initialOptions
      const { children: _children, forks: _forks, ...each } = options
      const settings = { ...inherited, entryPoints: [child.file], outfile: join(into, name), bundle: true, format: 'esm', inject: [signals, DATA], loader: { ...inherited.loader, '.node': 'empty' }, plugins: [data(child.path), ...plugin({ ...each, builds: 'node', standIns: [], shared: { found: children, from: name } }) ?? []], ...(child.guessed ? { logLevel: 'silent' } : {}) } as BuildOptions
      let built
      try {
        built = await build.esbuild.build(settings)
      } catch (failure) {
        if (!child.guessed) throw failure
        result.warnings.push({ id: '', pluginName: 'orivon-shim', text: `${child.file} may be run by a thread or a child, and does not bundle: ${String((failure as Error).message)}`, location: null, notes: [], detail: undefined })
        continue
      }
      result.warnings.push(...built.warnings)
      if (built.outputFiles !== undefined) result.outputFiles?.push(...built.outputFiles)
      options.children?.push({ name, path: join(into, name) })
    }
  })
  const skips = options.forks === false
  return {
    step: {
      wants: (source) => !skips && (THREADED.test(source) || PINO.test(source) || /\b(?:spawn|execFile)(?:Sync)?\s*\(|\bfork\s*\(/.test(source)),
      apply: async (source, file) => {
        const found = forkTargets(source, file, root).filter(({ path, guessed, held }) => add(path, guessed, held) !== undefined)
        const all = [...new Set([...found.map(({ path }) => path), ...listed])]
        if (all.length === 0) return undefined
        let text = source
        // From the last, so that the earlier places stay where they are.
        for (const { path, span, as, prefix } of [...found].sort((a, b) => (b.span?.[0] ?? 0) - (a.span?.[0] ?? 0))) {
          if (span === undefined) continue
          const written = as === 'url' ? `new URL(${JSON.stringify(`file://${encodeURI(servedPath(path))}`)})` : served(path)
          text = `${text.slice(0, span[0])}${prefix ?? ''}${written}${text.slice(span[1])}`
        }
        return afterPrologue(text, entries(all))
      }
    }
  }
}
