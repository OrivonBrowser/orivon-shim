// The program knows its own name, as in Node. A bundle is one served script, so the plugin gives each module back the
// name its source file had: the file at its place below the app's folder, under the virtual root (the rule of the
// `dirname` option, plugin-options.ts).
//
// The entry point sets `process.argv[1]` to its own file before the first module runs, and remembers the address it is
// served at, so `cluster.fork()` and `new Worker(__filename)` load it (polyfills/page-file-url.ts). In each source file
// that asks: `import.meta.filename`, `dirname` and `main`; `require.main`; `import.meta.url` where it is read as the
// module's own file (by `fileURLToPath`, `createRequire`, or beside `pathToFileURL` or `process.argv`); and the literal
// calls of a `createRequire(import.meta.url)`, which are bundled. In a CommonJS file, `module.parent`, and
// `require.main.require` of one string, which is bundled from the program's folder. Every other `import.meta.url` is left, so
// `new URL('./asset', import.meta.url)` keeps naming the served asset.
//
// A classic script (`iife`, `cjs`) has no `import.meta`, and esbuild leaves it empty there. In those formats a module
// that names it reads an object of the shim's own: `url` the address the script is served at, the three values above,
// and `resolve`. A member the build's `define` sets is left for esbuild.
//
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { existsSync, realpathSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import type { PluginBuild } from 'esbuild'
import { maskSource } from './source-mask.ts'
import { placeName, rootOf } from './places.ts'
import { afterPrologue } from './source-pass.ts'
import type { SourceStep } from './source-pass.ts'

/** Where a module's file is, as expressions of the bundle: its path, its folder and its `file:` URL. */
/**
 * Where a file of the bundle stands, as expressions. `id` tells it from every other file: it is `filename`, but where the
 * `dirname` option gives every module the built main's folder, in which each package's `index.js` has one name.
 */
export interface Place { readonly filename: string, readonly dirname: string, readonly url: string, readonly id: string }
export type PlaceOf = (file: string) => Place

const ENTRY = 'orivon-shim-entry:'
/** What `inject` names the module of a build's one entry point. */
const ONLY_ENTRY = `${ENTRY}only`
const ENTRY_NAMESPACE = 'orivon-shim-entry'
const MAIN = 'globalThis[Symbol.for("orivon.shim.main")]'

/**
 * The files the build was given to start from, by their real paths. One of this package's own (the Worker runtime, the
 * shared runtime) is no program: it runs before one, which is left to name itself.
 */
export function entryFiles (build: PluginBuild, packageSources: string): Set<string> {
  const given = build.initialOptions.entryPoints ?? []
  const names = Array.isArray(given) ? given.map((entry) => typeof entry === 'string' ? entry : entry.in) : Object.values(given)
  const from = build.initialOptions.absWorkingDir ?? process.cwd()
  const extensions = build.initialOptions.resolveExtensions ?? ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.mts', '.cts']
  const files = new Set<string>()
  for (const name of names) {
    const base = resolve(from, name)
    const found = [base, ...extensions.map((ext) => base + ext), ...extensions.map((ext) => join(base, `index${ext}`))]
      .find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
    const file = found === undefined ? undefined : realpathSync(found)
    if (file !== undefined && !file.startsWith(packageSources)) files.add(file)
  }
  return files
}

/**
 * The address of the running classic script, as an expression of the bundle. Only a script element is believed: any
 * element with `name="currentScript"` answers `document.currentScript` in its place, and names an address of its own.
 */
export const CURRENT_SCRIPT = "(s => s?.tagName?.toUpperCase?.() === 'SCRIPT' ? s.src : undefined)(globalThis.document?.currentScript)"

/** Where each classic bundle's script was loaded from, by its entry's name, recorded while the script still says. */
export const SCRIPTS = 'orivon.shim.scripts'

/** The name the one entry of a build is recorded under; none where the build has more. */
export function scriptKey (build: PluginBuild, entries: ReadonlySet<string>): string | undefined {
  return entries.size === 1 ? placeName(rootOf(build, undefined), [...entries][0]!) : undefined
}

/**
 * The module an entry point runs first. It names the program (`require.main`, `process.argv[1]`) and remembers where the
 * script is served: the address a fork was asked for, else the script's own. The first bundle of a realm names it.
 */
function preludeSource (place: Place, format: string | undefined, key: string | undefined): string {
  const own = format === 'esm' ? 'import.meta.url' : `(${CURRENT_SCRIPT} || globalThis.location?.href)`
  const record = format === 'esm' || key === undefined
    ? ''
    : `const running = ${CURRENT_SCRIPT}
if (running) (globalThis[Symbol.for('${SCRIPTS}')] ||= new Map()).set(${JSON.stringify(key)}, running)
`
  return `${record}const path = ${place.filename}
if (!${MAIN}) {
  ${MAIN} = { id: '.', filename: path, path: ${place.dirname}, exports: {}, loaded: false, children: [], paths: [] }
  const argv = typeof process === 'object' ? process.argv : undefined
  if (argv) {
    let served
    try { served = argv.length > 1 ? new URL(argv[1], globalThis.location?.origin).href : ${own} } catch {}
    // A fork has set argv[1] to what it was asked to run (worker/runtime-fork.ts), which stays, as in Node.
    if (argv.length <= 1) argv.splice(0, argv.length, process.execPath || '/usr/local/bin/node', path)
    else if (!globalThis[Symbol.for('orivon.shim.forked')]) argv[1] = path
    if (served && /^https?:/.test(served)) {
      const known = (globalThis[Symbol.for('orivon.shim.served')] ||= new Map())
      known.set(path, served).set(argv[1], served)
    }
  }
}
`
}

const SCRIPT = `${ENTRY}script`
const META = '__orivonImportMeta'

/** What answers a module's `import.meta` in a classic script. The script's address is read as the script first runs. */
function scriptSource (): string {
  return `const url = ${CURRENT_SCRIPT} || globalThis[Symbol.for('orivon.shim.served')]?.get(typeof process === 'object' ? process.argv?.[1] : undefined) || globalThis.location?.href
const builtins = ${JSON.stringify(builtinModules)}
export default (filename, dirname, main) => ({
  url, filename, dirname, main,
  resolve (specifier) {
    const name = String(specifier)
    if (name.startsWith('node:')) return name
    if (builtins.includes(name)) return 'node:' + name
    if (/^(?:\\.{0,2}\\/|[a-z][a-z0-9+.-]*:)/i.test(name)) return new URL(name, url).href
    throw Object.assign(new Error("Cannot find package '" + name + "' imported from " + filename), { code: 'ERR_MODULE_NOT_FOUND' })
  }
})
`
}

/** Whether the build's output is a classic script or CommonJS, where `import.meta` is empty. */
function emptiesImportMeta ({ format, platform }: PluginBuild['initialOptions']): boolean {
  return (format ?? (platform === 'neutral' ? 'esm' : 'iife')) !== 'esm'
}

interface Edit { readonly start: number, readonly end: number, readonly text: string }

/** Every match of `pattern` in `text`. */
function matches (text: string, pattern: RegExp): RegExpExecArray[] {
  return [...text.matchAll(pattern)] as RegExpExecArray[]
}

const escapeName = (name: string): string => name.replace(/[\\$]/g, '\\$&')

/** The names a file calls `name` by: its own, and each one an import or a destructure gave it (a minified package's `as t`). */
function aliases (mask: string, name: string): string {
  const given = matches(mask, new RegExp(`(?<![\\w$])${name}\\s*(?:\\bas\\b|:)\\s*([A-Za-z_$][\\w$]*)`, 'g')).map((match) => match[1] as string)
  return [name, ...given].map(escapeName).join('|')
}

const META_URL = 'import\\.meta\\.url(?![\\w$])'
/** What stands beside `import.meta.url` when a program asks whether it is the file that was run. */
const RUN_AS = '(?:pathToFileURL|process\\s*\\.\\s*argv)'

/** The places where `import.meta.url` is read as the module's own file. */
export function fileUrlReads (source: string, mask: string): number[] {
  const found = new Set<number>()
  const add = (pattern: RegExp): void => {
    for (const match of matches(mask, pattern)) found.add(match.index + match[0].indexOf('import.meta.url'))
  }
  const toPath = `(?:${aliases(mask, 'fileURLToPath')}|${aliases(mask, 'fileURLToPathBuffer')})`
  const create = `(?:${aliases(mask, 'createRequire')})`
  add(new RegExp(`(?<![\\w$])(?:${toPath}|${create})\\s*\\(\\s*${META_URL}`, 'g'))
  add(new RegExp(`${META_URL}\\s*[!=]==?\\s*[^;&|?]{0,80}?${RUN_AS}`, 'g'))
  add(new RegExp(`${RUN_AS}[^;&|?]{0,80}?[!=]==?\\s*${META_URL}`, 'g'))
  add(new RegExp(`${META_URL}\\s*\\.\\s*(?:endsWith|includes)\\s*\\([^;]{0,80}?process\\s*\\.\\s*argv`, 'g'))
  // `fileURLToPath(new URL('.', import.meta.url))` is the module's folder, not an asset.
  const folder = new RegExp(`(?<![\\w$])${toPath}\\s*\\(\\s*new\\s+URL\\s*\\(\\s*(['"])(?:\\.\\.?\\/?|(?:\\.\\.\\/)+)\\1\\s*,\\s*${META_URL}`, 'g')
  for (const match of matches(source, folder)) {
    const at = match.index + match[0].length - 'import.meta.url'.length
    if (mask.startsWith('import.meta.url', at)) found.add(at)
  }
  return [...found]
}

/** A call of a `createRequire(import.meta.url)` whose request is one string: the callee, which becomes `require`. */
interface LiteralCall { readonly start: number, readonly end: number, readonly request: string }

interface Requires {
  readonly calls: LiteralCall[]
  /** Renames that free the name `require`, where a file declared its own; `bundled` holds the calls that stay `require`. */
  readonly renames: (bundled: ReadonlySet<number>) => Edit[]
}

/** The index past the `}` that closes the `{` at `open`. */
function blockEnd (mask: string, open: number): number {
  let depth = 0
  for (let at = open; at < mask.length; at++) {
    if (mask[at] === '{') depth++
    else if (mask[at] === '}' && --depth === 0) return at + 1
  }
  return mask.length
}

/** The text from `at` on that `pattern`, which is sticky, matches there. */
function here (text: string, at: number, pattern: RegExp): string | undefined {
  pattern.lastIndex = at
  return pattern.exec(text)?.[0]
}

/**
 * What stands behind the `)` of a parameter list that ends at `at`, past a return type on one line: where its body opens,
 * or that an arrow gives an expression. In steps, since one pattern with blanks at each joint tries every way to share them out.
 */
function bodyAfter (mask: string, at: number): number | 'expression' | undefined {
  let next = at + (here(mask, at, /\s*/y) as string).length
  if (mask[next] === ':') {
    const type = here(mask, next + 1, /[\w$<>[\]|&.\s]+/y)
    if (type === undefined || /[^\S ]/.test(type.trim())) return undefined
    next += 1 + type.length
  }
  const found = here(mask, next, /=>\s*\{?|\{/y)
  if (found === undefined) return undefined
  return found.endsWith('{') ? next + found.length - 1 : 'expression'
}

/**
 * Where a parameter of a method or of a parenthesised arrow takes over `name`: the bodies, as ranges, or `undefined`
 * for an arrow whose body is an expression, whose end this cannot tell.
 */
export function parameterBodies (mask: string, name: string): Array<readonly [number, number]> | undefined {
  const bound = new RegExp(`(?:^|[,{\\[]|\\.\\.\\.)\\s*${escapeName(name)}\\s*(?=$|[,=:?}\\]])`)
  const bodies: Array<readonly [number, number]> = []
  for (const list of matches(mask, /\(([^()]*)\)/g)) {
    const opened = bodyAfter(mask, list.index + list[0].length)
    if (opened === undefined) continue
    if (!bound.test(list[1] as string) || /(?<![\w$.])(?:if|while|for|switch|with|catch)\s*$/.test(mask.slice(0, list.index))) continue
    if (opened === 'expression') return undefined
    bodies.push([opened, blockEnd(mask, opened)])
  }
  return bodies
}

/** True where `require` at `start`..`end` is the name of a method, which its callers write as it is. */
function namesMethod (mask: string, start: number, end: number): boolean {
  const open = /^\s*\(/.exec(mask.slice(end))
  if (open === null || /\bfunction\s*\*?\s*$/.test(mask.slice(0, start))) return false
  let depth = 0
  let at = end + open[0].length - 1
  for (; at < mask.length; at++) {
    if (mask[at] === '(') depth++
    else if (mask[at] === ')' && --depth === 0) break
  }
  const after = mask.slice(at + 1)
  // A call is never followed by a brace on its line. With a return type, only where a member can start.
  return /^[ \t]*\{/.test(after) || (/^[ \t]*:[^{};=\n]*\{/.test(after) && /(?:[{};,]|\b(?:static|async|public|private|protected))\s*$/.test(mask.slice(0, start)))
}

function createdRequires (source: string, mask: string): Requires {
  const create = `(?:[A-Za-z_$][\\w$]*\\s*\\.\\s*)?(?:${aliases(mask, 'createRequire')})\\s*\\(\\s*${META_URL}\\s*\\)`
  const calls: LiteralCall[] = []
  /** Whether the file's own `require` is one of these, so its other uses are renamed. */
  let ownRequire = false
  /** Adds the call whose callee is at `start`..`end` and whose `(` ends at `after`, if what it is given is one string. */
  const literal = (start: number, end: number, after: number): void => {
    const call = /^\s*(['"])([^'"\\\n]+)\1\s*\)/.exec(source.slice(after))
    if (call !== null) calls.push({ start, end, request: call[2] as string })
  }
  for (const match of matches(mask, new RegExp(`(?<![\\w$.])${create}\\s*\\(`, 'g'))) {
    literal(match.index, match.index + match[0].slice(0, -1).trimEnd().length, match.index + match[0].length)
  }
  for (const declared of matches(mask, new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${create}(?!\\s*\\()`, 'g'))) {
    const name = declared[1] as string
    const word = `(?<![\\w$])${escapeName(name)}(?![\\w$])`
    // Another binding of the same name (a second declaration, a parameter) may be what a call reaches: such a file is left.
    const declarations = matches(mask, new RegExp(`(?:\\b(?:const|let|var|function|class)\\s+${word}|${word}\\s*=>|(?:function[^()]*|catch\\s*)\\([^()]*${word}[^()]*\\))`, 'g'))
    const shadowed = declarations.length === 1 ? parameterBodies(mask, name) : undefined
    if (shadowed === undefined) continue
    for (const call of matches(mask, new RegExp(`(?<![\\w$.])${escapeName(name)}\\s*\\(`, 'g'))) {
      if (shadowed.some(([from, to]) => call.index > from && call.index < to)) continue
      literal(call.index, call.index + name.length, call.index + call[0].length)
    }
    ownRequire ||= name === 'require' && !/export\s*\{[^}]*(?<![\w$])require(?![\w$])/.test(mask)
  }
  // A call the build bundles stays `require`; every other use is the file's own, renamed, and runs as Node's.
  const renames = (bundled: ReadonlySet<number>): Edit[] => {
    if (!ownRequire) return []
    const out: Edit[] = []
    // In `import { require as r }`, or an `export { require } from`, the word is another module's export.
    const theirs = matches(mask, /(?<![\w$.])(?:import\s*(?:[A-Za-z_$][\w$]*\s*,\s*)?\{[^{}]*\}|export\s*\{[^{}]*\}\s*from)(?![\w$])/g)
      .map((clause) => [clause.index, clause.index + clause[0].length] as const)
    for (const use of matches(mask, /(?<![\w$.])require(?![\w$])/g)) {
      const end = use.index + use[0].length
      const rest = mask.slice(end)
      // Before a `:` it is a key only where a key can stand: in `a ? require : b` it is the file's function.
      if (bundled.has(use.index) || (/^\s*:/.test(rest) && /[{,;]\s*$/.test(mask.slice(0, use.index))) || namesMethod(mask, use.index, end) || theirs.some(([from, to]) => use.index > from && use.index < to)) continue
      const shorthand = /[{,]\s*$/.test(mask.slice(0, use.index)) && /^\s*[,}]/.test(rest)
      out.push({ start: use.index, end: use.index + use[0].length, text: shorthand ? 'require: __orivonRequire' : '__orivonRequire' })
    }
    // `export const require` goes on exporting that name.
    const exported = /(?<![\w$.])export\s+(?=(?:const|let|var)\s+require(?![\w$]))/.exec(mask)
    if (exported !== null) {
      out.push({ start: exported.index, end: exported.index + exported[0].length, text: '' })
      out.push({ start: source.length, end: source.length, text: '\n;export { __orivonRequire as require }\n' })
    }
    return out
  }
  return { calls, renames }
}

/** True where the build can bundle `request` from `file`. What it cannot would fail the build as a `require`, and is left to run time. */
async function bundles (build: PluginBuild, request: string, file: string): Promise<boolean> {
  if (request.endsWith('.node')) return false
  const found = await build.resolve(request, { kind: 'require-call', resolveDir: dirname(file), importer: file, namespace: 'file' })
  return found.errors.length === 0 && !found.external
}

/** Whether what is at `at` is the first on its line or in its file, or follows a statement. Read back from there: a pattern would try each blank line above as a start. */
function startsStatement (mask: string, at: number): boolean {
  let before = at - 1
  while (before >= 0 && mask[before] !== '\n' && /\s/.test(mask[before] as string)) before--
  return before < 0 || ';}\n'.includes(mask[before] as string)
}

/** True for a file esbuild takes as an ES module by its text or its name, which gets an `import` and not a `require`. */
export function isEsm (mask: string, file: string): boolean {
  const extension = extname(file)
  if (extension === '.mjs' || extension === '.mts') return true
  if (extension === '.cjs' || extension === '.cts') return false
  if (/\bimport\s*\.\s*meta\b/.test(mask)) return true
  return matches(mask, /\b(?:import\b(?:\s+[\w$*{'"]|\s*[*{'"])|export(?:\s+[\w$*{]|\s*[*{]))/g).some(({ index }) => startsStatement(mask, index))
}

/** `console.Console` read from the global console, which has it once the `console` module has loaded. */
const CONSOLE_CLASS = /(?<![\w$.])console\s*(?:\.\s*Console(?![\w$])|\[\s*['"]Console['"]\s*\])|\{[^{}]*(?<![\w$])Console(?![\w$])[^{}]*\}\s*=\s*console(?![\w$.])/g

/** A file with a `module` of its own, which `module.parent` then reads. */
export const OWN_MODULE = /\b(?:const|let|var|function|class)\s+module(?![\w$])|[(,]\s*module\s*(?=[,)=])|(?<![\w$.])module\s*=>|\{[^{}]*(?<![\w$.])module(?![\w$])[^{}]*\}\s*(?:=[^=]|of\b)/

const WANTS = /import\s*\.\s*meta|require\s*\.\s*main|module\s*\.\s*parent|createRequire|Console/

export function identityStep (build: PluginBuild, placeOf: PlaceOf, packageSources: string): SourceStep {
  let entries = entryFiles(build, packageSources)
  // One entry point gets the prelude through esbuild's `inject`, which leaves the file to whoever loads it. With more,
  // `inject` cannot tell them apart, and each entry file starts with an import of its own.
  const injected = build.initialOptions.bundle === true && entries.size === 1
  if (injected) {
    const inject = build.initialOptions.inject ?? []
    if (!inject.includes(ONLY_ENTRY)) build.initialOptions.inject = [...inject, ONLY_ENTRY]
  }
  build.onStart(() => { entries = entryFiles(build, packageSources) })
  build.onResolve({ filter: new RegExp(`^${ENTRY}`) }, (args) => {
    const named = args.path.slice(ENTRY.length)
    // esbuild writes the path of a module of a namespace as given: an entry file is named by its place.
    return { path: named === 'only' || named === 'script' ? named : placeName(rootOf(build, undefined), named), namespace: ENTRY_NAMESPACE, pluginData: named }
  })
  build.onLoad({ filter: /.*/, namespace: ENTRY_NAMESPACE }, (args) => {
    const named = args.pluginData as string
    if (named === 'script') return { contents: scriptSource(), loader: 'js' }
    // The options are the caller's own object, which may carry the injected name into a build of other entry points.
    const file = named === 'only' ? (entries.size === 1 ? [...entries][0] : undefined) : named
    return { contents: file === undefined ? '' : preludeSource(placeOf(file), build.initialOptions.format, scriptKey(build, entries)), loader: 'js' }
  })
  const isEntry = (file: string): boolean => entries.size > 0 && (entries.has(file) || entries.has(realpathSync(file)))

  return {
    wants: (source, file) => build.initialOptions.bundle === true && (WANTS.test(source) || (!injected && isEntry(file))),
    apply: async (source, file) => {
      const mask = maskSource(source)
      const place = placeOf(file)
      const entry = isEntry(file)
      const edits: Edit[] = []
      const classic = emptiesImportMeta(build.initialOptions)
      const replace = (start: number, length: number, text: string): void => { edits.push({ start, end: start + length, text }) }

      for (const match of matches(mask, /(?<![\w$.])import\s*\.\s*meta\s*\.\s*(dirname|filename|main)(?![\w$])(?!\s*=[^=])/g)) {
        const name = match[1]
        replace(match.index, match[0].length, name === 'main' ? String(entry) : `(${name === 'dirname' ? place.dirname : place.filename})`)
      }
      for (const match of matches(mask, /\{[^{}]*(?<![\w$])(?:dirname|filename|main)(?![\w$])[^{}]*\}\s*=\s*(import\s*\.\s*meta)(?![\w$])(?!\s*\.)/g)) {
        const meta = match[1] as string
        replace(match.index + match[0].length - meta.length, meta.length, `({ url: ${classic ? META : 'import.meta'}.url, dirname: ${place.dirname}, filename: ${place.filename}, main: ${String(entry)} })`)
      }

      // `require.main === module` is decided here: the build knows which file the program starts from.
      const compared = new Set<number>()
      const esm = isEsm(mask, file)
      // `require.main.require` loads from the program's folder, which only a build of one program knows.
      const program = entries.size === 1 ? [...entries][0] : undefined
      if (!esm && program !== undefined) {
        for (const match of matches(mask, /(?<![\w$.])require\s*\.\s*main\s*\.\s*require\s*\(/g)) {
          const call = /^\s*(['"])([^'"\\\n]+)\1\s*\)/.exec(source.slice(match.index + match[0].length))
          if (call === null) continue
          const request = call[2] as string
          const target = request.startsWith('.') ? resolve(dirname(program), request) : request
          if (!await bundles(build, target, file)) continue
          const length = match[0].length + call[0].length
          compared.add(match.index)
          replace(match.index, length, `require(${JSON.stringify(target)}${'\n'.repeat(source.slice(match.index, match.index + length).split('\n').length - 1)})`)
        }
      }
      // A library asks `!module.parent` whether it was run: the entry has none, every other file was loaded by one.
      if (!esm && !OWN_MODULE.test(mask)) {
        for (const match of matches(mask, /(?<![\w$.]|delete\s)module\s*\.\s*parent(?![\w$])(?!\s*(?:=[^=]|\|\|=|\?\?=|&&=))/g)) {
          replace(match.index, match[0].length, entry ? 'null' : MAIN)
        }
      }
      for (const match of matches(mask, /(?<![\w$.])(?:require\s*\.\s*main\s*([!=])==?\s*module(?![\w$.])|module\s*([!=])==?\s*require\s*\.\s*main(?![\w$.]))/g)) {
        compared.add(match.index + match[0].indexOf('require'))
        replace(match.index, match[0].length, String(entry === ((match[1] ?? match[2]) === '=')))
      }
      for (const match of matches(mask, /(?<![\w$.])require\s*\.\s*main(?![\w$])(?!\s*=[^=])/g)) {
        if (!compared.has(match.index)) replace(match.index, match[0].length, MAIN)
      }

      for (const at of fileUrlReads(source, mask)) replace(at, 'import.meta.url'.length, `(${place.url})`)

      const { calls, renames } = createdRequires(source, mask)
      const bundled = new Set<number>()
      for (const call of calls) {
        if (!await bundles(build, call.request, file)) continue
        bundled.add(call.start)
        const text = source.slice(call.start, call.end)
        if (text === 'require') continue
        // The inline form's callee holds the `import.meta.url` an edit above reads: the whole callee goes.
        for (let at = edits.length - 1; at >= 0; at--) if (edits[at]!.start >= call.start && edits[at]!.end <= call.end) edits.splice(at, 1)
        replace(call.start, call.end - call.start, `require${'\n'.repeat(text.split('\n').length - 1)}`)
      }
      edits.push(...renames(bundled).filter((rename) => !edits.some((edit) => rename.start < edit.end && edit.start < rename.end)))

      // Whatever still names `import.meta` in a classic script reads the shim's object.
      let usesMeta = classic && edits.some((edit) => edit.text.includes(META))
      if (classic) {
        const defined = Object.keys(build.initialOptions.define ?? {}).filter((key) => key.startsWith('import.meta'))
        for (const match of matches(mask, /(?<![\w$.])import\s*\.\s*meta(?![\w$])/g)) {
          const end = match.index + match[0].length
          const member = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/.exec(mask.slice(end))?.[1]
          const reached = member === undefined ? 'import.meta' : `import.meta.${member}`
          if (defined.some((key) => key === reached || key.startsWith(`${reached}.`))) continue
          if (edits.some((edit) => match.index < edit.end && edit.start < end)) continue
          replace(match.index, match[0].length, META)
          usesMeta = true
        }
      }

      let contents = source
      for (const edit of edits.sort((a, b) => b.start - a.start)) contents = contents.slice(0, edit.start) + edit.text + contents.slice(edit.end)

      // What runs before the module's own code, on its first line: the program's name, and `console.Console`.
      const usesConsoleClass = matches(source, CONSOLE_CLASS).some((match) => mask[match.index] !== ' ')
      const first = [...(entry && !injected ? [`${ENTRY}${file}`] : []), ...(usesConsoleClass ? ['console'] : [])]
        .map((name) => esm ? `import ${JSON.stringify(name)};` : `require(${JSON.stringify(name)});`).join('')
      const meta = usesMeta
        ? `import __orivonMetaOf from ${JSON.stringify(SCRIPT)};var ${META} = __orivonMetaOf(${place.filename}, ${place.dirname}, ${String(entry)});`
        : ''
      if (first + meta !== '') contents = afterPrologue(contents, first + meta)
      return contents === source ? undefined : contents
    }
  }
}
