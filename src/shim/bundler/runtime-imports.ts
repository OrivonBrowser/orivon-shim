// Two changes to an app's sources, as one step of the source pass. A non-literal `import()` becomes a call of the
// shim's loader (polyfills/module-import.ts), which knows the app's files, its packages and builtins, and leaves the
// engine's own `import()` what the engine can serve. A `register('<literal>')` of `module` gets the hook module it names
// bundled, since a page has no file to read it from. A string literal in `import()`, and the patterns esbuild bundles
// itself, stay esbuild's. Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { dirname } from 'node:path'
import type { Loader, PluginBuild } from 'esbuild'
import type { SourceStep } from './source-pass.ts'

interface Token {
  readonly type: 'name' | 'punct' | 'string' | 'head' | 'middle' | 'tail' | 'other'
  readonly text: string
  readonly start: number
  readonly end: number
}

const BEFORE_EXPRESSION = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])
const PUNCT = /\?\.|\.\.\.|=>|\+\+|--|\?\?|[{}()[\].,;:?+\-*/%=<>!&|^~@#]/y
const NAME = /[\p{ID_Start}$_\\][\p{ID_Continue}$\u200c\u200d\\]*/uy
const NUMBER = /\.?\d[\w.]*/y

/** Where a quoted string that opens at `at` ends, past its quote; the line's end where it does not close. */
function stringEnd (source: string, at: number): number {
  const quote = source[at]
  for (let i = at + 1; i < source.length; i += 1) {
    if (source[i] === '\\') i += 1
    else if (source[i] === quote) return i + 1
    else if (source[i] === '\n') return i
  }
  return source.length
}

/** Where a regular expression that opens at `at` ends, or undefined when the line holds none. */
function regexEnd (source: string, at: number): number | undefined {
  let inClass = false
  for (let i = at + 1; i < source.length && source[i] !== '\n'; i += 1) {
    if (source[i] === '\\') i += 1
    else if (inClass) inClass = source[i] !== ']'
    else if (source[i] === '[') inClass = true
    else if (source[i] === '/') return i + 1
  }
  return undefined
}

/**
 * The tokens of JavaScript or TypeScript, comments left out: enough to tell an `import(` that is code from one in a
 * string, a comment, a template's text or a regular expression.
 */
export function tokenize (source: string): Token[] {
  const tokens: Token[] = []
  /** For each open brace, whether it is a template's `${`. */
  const braces: boolean[] = []
  let at = source.startsWith('#!') ? source.indexOf('\n') + 1 || source.length : 0
  const push = (type: Token['type'], end: number): void => {
    tokens.push({ type, text: source.slice(at, end), start: at, end })
    at = end
  }
  /** The template text from `from` to its closing backtick or next `${`. */
  const template = (from: number, opening: boolean): void => {
    for (let i = from; i < source.length; i += 1) {
      if (source[i] === '\\') {
        i += 1
      } else if (source[i] === '`') {
        push(opening ? 'string' : 'tail', i + 1)
        return
      } else if (source[i] === '$' && source[i + 1] === '{') {
        braces.push(true)
        push(opening ? 'head' : 'middle', i + 2)
        return
      }
    }
    push('other', source.length)
  }
  const match = (pattern: RegExp): number | undefined => {
    pattern.lastIndex = at
    return pattern.test(source) ? pattern.lastIndex : undefined
  }
  while (at < source.length) {
    const char = source[at] as string
    if (/\s/.test(char)) {
      at += 1
    } else if (char === '/' && source[at + 1] === '/') {
      const line = source.indexOf('\n', at)
      at = line === -1 ? source.length : line
    } else if (char === '/' && source[at + 1] === '*') {
      const close = source.indexOf('*/', at + 2)
      at = close === -1 ? source.length : close + 2
    } else if (char === '"' || char === "'") {
      push('string', stringEnd(source, at))
    } else if (char === '`') {
      template(at + 1, true)
    } else if (char === '}' && braces.at(-1) === true) {
      braces.pop()
      template(at + 1, false)
    } else if (char === '/') {
      const last = tokens.at(-1)
      const divides = last !== undefined && (last.type === 'string' || last.type === 'tail' || last.type === 'other' ||
        (last.type === 'name' && !BEFORE_EXPRESSION.has(last.text)) || last.text === ')' || last.text === ']' || last.text === '++' || last.text === '--')
      const end = divides ? undefined : regexEnd(source, at)
      push(end === undefined ? 'punct' : 'other', end ?? at + 1)
    } else {
      const number = match(NUMBER)
      const name = number === undefined ? match(NAME) : undefined
      if (number !== undefined) push('other', number)
      else if (name !== undefined) push('name', name)
      else {
        const punct = match(PUNCT)
        if (punct === undefined) {
          push('other', at + 1)
        } else {
          if (source[at] === '{') braces.push(false)
          else if (source[at] === '}') braces.pop()
          push('punct', punct)
        }
      }
    }
  }
  return tokens
}

/** The index of the `)` that closes the `(` at `open`, the first argument's tokens and whether it has a `:` of its own, or undefined. */
function call (tokens: Token[], open: number): { close: number, first: Token[], annotated: boolean } | undefined {
  let depth = 0
  let firstEnd: number | undefined
  let questions = 0
  let annotated = false
  for (let i = open; i < tokens.length; i += 1) {
    const { type, text } = tokens[i] as Token
    if (type === 'head') depth += 1
    else if (type === 'tail') depth -= 1
    else if (type !== 'punct') continue
    if (text === '(' || text === '[' || text === '{') depth += 1
    else if (text === ')' || text === ']' || text === '}') depth -= 1
    else if (depth === 1 && text === ',') firstEnd ??= i
    else if (depth === 1 && text === '?') questions += 1
    else if (depth === 1 && text === ':') {
      if (questions === 0) annotated = true
      else questions -= 1
    }
    if (depth === 0) return { close: i, first: tokens.slice(open + 1, firstEnd ?? i), annotated }
  }
  return undefined
}

const RELATIVE = /^['"`]\.\.?\//

/** Whether esbuild bundles what this argument names: a literal, a choice of two, or a `./` pattern it globs. */
function esbuildBundles (first: Token[]): boolean {
  const [head, second] = first
  if (head === undefined) return true
  if (first.length === 1 && head.type === 'string') return true
  if (RELATIVE.test(head.text) && (head.type === 'head' || (head.type === 'string' && second?.text === '+'))) return true
  const question = first.findIndex((token) => token.text === '?')
  return question !== -1 && first.length === question + 4 && first[question + 1]?.type === 'string' && first[question + 2]?.text === ':' && first[question + 3]?.type === 'string'
}

/** What `import(` becomes: a function that gives its own file's `import()` to the loader, so a relative specifier resolves as it did. */
const LOADER = '(s,o)=>import("node:module").then((m)=>m.default[Symbol.for("orivon.module.import")]((a,b)=>{const t=b?.with?.type;return t==="json"?import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a,{with:{type:"json"}}):t==="css"?import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a,{with:{type:"css"}}):import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a)},s,o))'
const OPEN = `Reflect.apply(${LOADER},void 0,[`
const CLOSE = '])'

interface Change { readonly start: number, readonly end: number, readonly text: string }

/** The non-literal `import()` calls of `source`, each as the two changes around its arguments. */
function importChanges (source: string, tokens: Token[]): Change[] {
  const changes: Change[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as Token
    if (token.text !== 'import' || tokens[i + 1]?.text !== '(') continue
    const before = tokens[i - 1]?.text
    if (before === '.' || before === '?.') continue
    const found = call(tokens, i + 1)
    // A method named `import`, in a class, an object or a TypeScript interface.
    if (found === undefined || found.annotated || tokens[found.close + 1]?.text === '{') continue
    if (esbuildBundles(found.first)) continue
    const open = tokens[i + 1] as Token
    const close = tokens[found.close] as Token
    const gap = source.slice(token.start, open.end).replace(/[^\n]/g, '')
    changes.push({ start: token.start, end: open.end, text: `${OPEN}${gap}` }, { start: close.start, end: close.end, text: CLOSE })
  }
  return changes
}

/** The `register('<literal>', ...)` calls of a file that imports `module`, each literal wrapped with a lazy import of the module it names. */
async function registerChanges (build: PluginBuild, tokens: Token[], file: string): Promise<Change[]> {
  if (!tokens.some((token) => token.type === 'string' && /^['"](?:node:)?module['"]$/.test(token.text))) return []
  const changes: Change[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i]?.text !== 'register' || tokens[i + 1]?.text !== '(') continue
    const literal = tokens[i + 2]
    const after = tokens[i + 3]?.text
    if (literal?.type !== 'string' || (after !== ',' && after !== ')') || literal.text.includes('\\')) continue
    const name = literal.text.slice(1, -1)
    if (name.startsWith('data:')) continue
    // Only a module the build finds; any other call, and any other `register`, is left as written.
    const found = await build.resolve(name, { kind: 'dynamic-import', resolveDir: dirname(file), importer: file })
    if (found.errors.length > 0 || found.external) continue
    changes.push({ start: literal.start, end: literal.end, text: `((globalThis[Symbol.for("orivon.module.hookModules")]??=new Map()).set(${literal.text},()=>import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ ${literal.text})),${literal.text})` })
  }
  return changes
}

function apply (source: string, changes: Change[]): string {
  let out = ''
  let at = 0
  for (const change of changes.sort((a, b) => a.start - b.start)) {
    out += source.slice(at, change.start) + change.text
    at = change.end
  }
  return out + source.slice(at)
}

const NON_LITERAL_IMPORT = /\bimport\s*(?:\/\*[\s\S]*?\*\/\s*)*\(/
const REGISTERS = /\bregister\s*\(\s*['"]/

/**
 * The step. `skips` names the files left alone: the shim's own packages. JSX is compiled to JavaScript first where it
 * holds such a call, since its text is no JavaScript a tokenizer can read; the JSX settings are the build's options,
 * not a `tsconfig.json`'s.
 */
export function runtimeImportStep (build: PluginBuild, skips: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => (NON_LITERAL_IMPORT.test(source) || REGISTERS.test(source)) && !skips(file),
    apply: async (source, file, loader) => {
      let text = source
      let compiled: Loader | undefined
      if (loader === 'jsx' || loader === 'tsx') {
        if (!/\bimport\s*\(\s*(?!['"\s])/.test(source)) return undefined
        const { jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev } = build.initialOptions
        const settings = Object.fromEntries(Object.entries({ jsx, jsxFactory, jsxFragment, jsxImportSource, jsxDev }).filter(([, value]) => value !== undefined))
        text = (await build.esbuild.transform(source, { ...settings, loader, sourcefile: file, sourcemap: 'inline', ...(jsx === 'preserve' ? { jsx: 'automatic' as const } : {}) })).code
        compiled = 'js'
      }
      const tokens = tokenize(text)
      const changes = [...importChanges(text, tokens), ...await registerChanges(build, tokens, file)]
      if (changes.length === 0) return undefined
      const contents = apply(text, changes)
      return compiled === undefined ? contents : { contents, loader: compiled }
    }
  }
}
