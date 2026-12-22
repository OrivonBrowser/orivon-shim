// Two changes to an app's sources, as one step of the source pass. A non-literal `import()` becomes a call of the
// shim's loader (polyfills/module-import.ts), which knows the app's files, its packages and builtins, and leaves the
// engine's own `import()` what the engine can serve. A `register('<literal>')` of `module` gets the hook module it names
// bundled, since a page has no file to read it from. A string literal in `import()`, and the patterns esbuild bundles
// itself, stay esbuild's. An `import()` written in a string that `Function` or `eval` compiles, which a CommonJS package
// does to keep a compiler from turning it into `require`, is handed the file's own `import()`. Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { createHash } from 'node:crypto'
import { dirname, relative } from 'node:path'
import type { Loader, PluginBuild } from 'esbuild'
import { nodesOf, parseJavaScript, toJavaScript } from './source-pass.ts'
import type { AnyNode, SourceStep } from './source-pass.ts'

const RELATIVE = /^\.\.?\//

const isString = (node: AnyNode): boolean => node.type === 'Literal' && typeof node.value === 'string'
const isPlainTemplate = (node: AnyNode): boolean => node.type === 'TemplateLiteral' && node.expressions.length === 0

/** Whether esbuild bundles what this argument names: a literal, a choice of two, or a `./` pattern it globs. */
export function esbuildBundles (argument: AnyNode): boolean {
  if (isString(argument) || isPlainTemplate(argument)) return true
  if (argument.type === 'ConditionalExpression') return isString(argument.consequent) && isString(argument.alternate)
  if (argument.type === 'TemplateLiteral') return RELATIVE.test(argument.quasis[0].value.raw)
  let left = argument
  while (left.type === 'BinaryExpression' && left.operator === '+') left = left.left
  return left !== argument && isString(left) && RELATIVE.test(left.value)
}

/** The keyword of the calls written into an app's code, apart so this file holds no call of its own for a scan of it to read. */
const IMPORT = 'import'
/** What `import(` becomes: a function that gives its own file's `import()` to the loader, so a relative specifier resolves as it did. */
const LOADER = '(s,o)=>import("node:module").then((m)=>m.default[Symbol.for("orivon.module.import")]((a,b)=>{const t=b?.with?.type;return t==="json"?import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a,{with:{type:"json"}}):t==="css"?import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a,{with:{type:"css"}}):import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ a)},s,o))'
const OPEN = `Reflect.apply(${LOADER},void 0,[`
const CLOSE = '])'

interface Change { readonly start: number, readonly end: number, readonly text: string }

/**
 * From `import` to the `(` of its arguments. A block comment is spelled so that it ends at its first close: a lazy one
 * can also span the next comment, and a run of comments before a mismatch then takes exponential time.
 */
export const OPENING = /import\b(?:\s|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/|\/\/[^\n]*\n)*\(/y

/** Where the engine's compiled strings find the `import()` of the file that wrote them. */
const EVALUATED = 'globalThis[Symbol.for("orivon.module.evalImports")]'

interface Compiled {
  /** The string literal that holds the code. */
  readonly literal: AnyNode
  readonly code: string
  /** The code as acorn reads it, and how much of what it read comes ahead of the string's own text. */
  readonly program: AnyNode
  readonly lead: number
}

const stringValue = (node: AnyNode): string | undefined =>
  isString(node) ? node.value as string : isPlainTemplate(node) ? node.quasis[0].value.cooked as string : undefined

/** The code `node` hands to `Function` or to `eval`, when it is written there as text and holds an `import()`. */
function compiledCode (node: AnyNode, bound: ReadonlySet<string>): Compiled | undefined {
  if (node.type !== 'CallExpression' && node.type !== 'NewExpression') return undefined
  const callee = node.callee as AnyNode
  const target = callee.type === 'SequenceExpression' ? callee.expressions.at(-1) as AnyNode : callee
  if (target.type !== 'Identifier' || (target.name !== 'Function' && target.name !== 'eval') || bound.has(target.name)) return undefined
  if (target.name === 'eval' && node.type === 'NewExpression') return undefined
  const given = node.arguments as AnyNode[]
  const texts = (target.name === 'eval' ? given.slice(0, 1) : given).map(stringValue)
  const code = texts.at(-1)
  if (code === undefined || texts.includes(undefined) || !/\bimport\b/.test(code)) return undefined
  const head = target.name === 'eval' ? '' : `(function (${texts.slice(0, -1).join(',')}\n) {\n`
  const program = parseJavaScript(target.name === 'eval' ? code : `${head}${code}\n})`)
  if (program === undefined) return undefined
  return { literal: given[target.name === 'eval' ? 0 : given.length - 1] as AnyNode, code, program, lead: head.length }
}

/** The names a file declares itself, so that its own `Function` or `eval` is not taken for the engine's. */
function declaredNames (nodes: readonly AnyNode[]): ReadonlySet<string> {
  const names = new Set<string>()
  const add = (node: AnyNode | null | undefined): void => { if (node?.type === 'Identifier') names.add(node.name as string) }
  for (const node of nodes) {
    if (node.type === 'VariableDeclarator' || node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') add(node.id as AnyNode)
    if (node.type === 'ImportSpecifier' || node.type === 'ImportDefaultSpecifier') add(node.local as AnyNode)
    if (/Function/.test(node.type)) for (const parameter of node.params as AnyNode[]) add(parameter)
  }
  return names
}

/**
 * The strings a file passes to the function a compiled string makes, where it can be seen: called at once, or kept
 * under a name (`load = new Function(...)`) that is called with a literal.
 */
function passedStrings (made: AnyNode, nodes: readonly AnyNode[]): string[] {
  const calls = (test: (callee: AnyNode) => boolean): AnyNode[] => nodes.filter((node) => node.type === 'CallExpression' && test(node.callee as AnyNode))
  const nameOf = (node: AnyNode | null | undefined): unknown => node?.type === 'MemberExpression' && node.computed !== true ? node.property.name : node?.name
  // What is kept may be the function itself or, for a string that returns one, the result of calling it.
  const holds = (value: AnyNode | null | undefined): boolean => value === made || (value?.type === 'CallExpression' && value.callee === made)
  const kept = nodes.flatMap((node) => node.type === 'VariableDeclarator' && holds(node.init as AnyNode | null) ? [nameOf(node.id as AnyNode)] : node.type === 'AssignmentExpression' && holds(node.right as AnyNode) ? [nameOf(node.left as AnyNode)] : [])
  const found = calls((callee) => callee === made || (callee.type === 'CallExpression' && callee.callee === made) || kept.includes(nameOf(callee)))
  return found.flatMap((call) => (call.arguments as AnyNode[]).map(stringValue)).filter((value) => value !== undefined)
}

/**
 * Each string given to `Function` or `eval` that holds an `import()`: the `import` in it becomes a function of the file
 * that wrote it, registered as the string is read, so a relative specifier resolves from that file. A specifier the
 * build can see, in the string or passed at the call, is bundled as a literal `import()` is; any other goes to the
 * shim's loader.
 */
async function compiledChanges (build: PluginBuild, source: string, nodes: readonly AnyNode[], file: string): Promise<Change[]> {
  const bound = declaredNames(nodes)
  const changes: Change[] = []
  for (const node of nodes) {
    const found = compiledCode(node, bound)
    if (found === undefined) continue
    const imports = [...nodesOf(found.program)].filter((one) => one.type === 'ImportExpression')
    if (imports.length === 0) continue
    const id = createHash('sha256').update(`${relative(build.initialOptions.absWorkingDir ?? process.cwd(), file)}:${node.start as number}`).digest('hex').slice(0, 12)
    const code = apply(found.code, imports.map((one) => {
      const start = one.start - found.lead
      OPENING.lastIndex = start
      const opening = (OPENING.exec(found.code) as RegExpExecArray)[0]
      return { start, end: start + opening.length, text: `${EVALUATED}["${id}"](` }
    }))
    const written = imports.map((one) => stringValue(one.source as AnyNode)).filter((value) => value !== undefined)
    const seen: string[] = []
    for (const name of new Set([...written, ...written.length === imports.length ? [] : passedStrings(node, nodes)])) {
      // Only what the build finds is bundled: the rest fails when it is asked for, as in Node.
      const resolved = await build.resolve(name, { kind: 'dynamic-import', resolveDir: dirname(file), importer: file })
      if (resolved.errors.length === 0 && !resolved.external) seen.push(name)
    }
    const literals = seen.map((name) => `s===${JSON.stringify(name)}?${IMPORT}(${JSON.stringify(name)}):`).join('')
    const { start, end } = found.literal
    const lines = source.slice(start, end).replace(/[^\n]/g, '')
    changes.push({ start, end, text: `((${EVALUATED}??={})["${id}"]??=(s,o)=>${literals}(${LOADER})(s,o),${JSON.stringify(code)})${lines}` })
  }
  return changes
}

/** The non-literal `import()` calls of a file, each as the two changes around its arguments. */
function importChanges (source: string, nodes: readonly AnyNode[]): Change[] {
  return nodes.filter((node) => node.type === 'ImportExpression' && !esbuildBundles(node.source as AnyNode)).flatMap((node) => {
    OPENING.lastIndex = node.start
    const opening = (OPENING.exec(source) as RegExpExecArray)[0]
    return [{ start: node.start, end: node.start + opening.length, text: `${OPEN}${opening.replace(/[^\n]/g, '')}` }, { start: node.end - 1, end: node.end, text: CLOSE }]
  })
}

/** The `register('<literal>', ...)` calls of a file that imports `module`, each literal wrapped with a lazy import of the module it names. */
async function registerChanges (build: PluginBuild, source: string, nodes: readonly AnyNode[], file: string): Promise<Change[]> {
  if (!nodes.some((node) => isString(node) && /^(?:node:)?module$/.test(node.value as string))) return []
  const changes: Change[] = []
  for (const node of nodes) {
    if (node.type !== 'CallExpression') continue
    const callee = node.callee as AnyNode
    const called = callee.type === 'MemberExpression' && callee.computed !== true ? callee.property as AnyNode : callee
    const literal = node.arguments[0] as AnyNode | undefined
    if (called.name !== 'register' || literal === undefined || !(isString(literal) || isPlainTemplate(literal))) continue
    const text = source.slice(literal.start, literal.end)
    const name = text.slice(1, -1)
    if (text.includes('\\') || name.startsWith('data:')) continue
    // Only a module the build finds; any other call, and any other `register`, is left as written.
    const found = await build.resolve(name, { kind: 'dynamic-import', resolveDir: dirname(file), importer: file })
    if (found.errors.length > 0 || found.external) continue
    changes.push({ start: literal.start, end: literal.end, text: `((globalThis[Symbol.for("orivon.module.hookModules")]??=new Map()).set(${text},()=>import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ ${text})),${text})` })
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

/** An `import(` whose argument is not one whole string, so a file with only lazy chunks by name is not parsed. */
const NON_LITERAL_IMPORT = /(?<![#$\w])import\s*(?:\/\*(?:[^*]|\*(?!\/))*\*\/\s*)*\((?!\s*(?:'[^'\\\n]*'|"[^"\\\n]*")\s*[,)])/
const REGISTERS = /\bregister\s*\(\s*['"`]/
/** A file that may compile a string holding an `import()`. */
const compiles = (source: string): boolean => /\bimport\s*\(/.test(source) && /\b(?:Function|eval)\b/.test(source)

/**
 * The step. `skips` names the files left alone: the shim's own packages. A file is read by parsing it, TypeScript and
 * JSX as the JavaScript esbuild makes of them, so a string, a comment, a regular expression, a method or a signature
 * that only looks like a call is none; and a change that would leave a file that no longer parses is not made.
 */
export function runtimeImportStep (build: PluginBuild, skips: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => (NON_LITERAL_IMPORT.test(source) || REGISTERS.test(source) || compiles(source)) && !skips(file),
    apply: async (source, file, loader) => {
      let text = source
      let compiled: Loader | undefined
      if (loader !== 'js') {
        try {
          text = await toJavaScript(build, source, file, loader)
        } catch {
          // The app's build reports what is wrong with the file.
          return undefined
        }
        compiled = 'js'
      }
      const program = parseJavaScript(text)
      if (program === undefined) return undefined
      const nodes = [...nodesOf(program)]
      const changes = [...importChanges(text, nodes), ...await compiledChanges(build, text, nodes, file), ...await registerChanges(build, text, nodes, file)]
      if (changes.length === 0) return undefined
      const contents = apply(text, changes)
      if (parseJavaScript(contents) === undefined) return undefined
      return compiled === undefined ? contents : { contents, loader: compiled }
    }
  }
}
