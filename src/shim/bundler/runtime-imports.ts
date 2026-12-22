// Two changes to an app's sources, as one step of the source pass. A non-literal `import()` becomes a call of the
// shim's loader (polyfills/module-import.ts), which knows the app's files, its packages and builtins, and leaves the
// engine's own `import()` what the engine can serve. A `register('<literal>')` of `module` gets the hook module it names
// bundled, since a page has no file to read it from. A string literal in `import()`, and the patterns esbuild bundles
// itself, stay esbuild's. Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { dirname } from 'node:path'
import type { Loader, PluginBuild } from 'esbuild'
import { nodesOf, parseJavaScript, toJavaScript } from './source-pass.ts'
import type { AnyNode, SourceStep } from './source-pass.ts'

const RELATIVE = /^\.\.?\//

const isString = (node: AnyNode): boolean => node.type === 'Literal' && typeof node.value === 'string'
const isPlainTemplate = (node: AnyNode): boolean => node.type === 'TemplateLiteral' && node.expressions.length === 0

/** Whether esbuild bundles what this argument names: a literal, a choice of two, or a `./` pattern it globs. */
function esbuildBundles (argument: AnyNode): boolean {
  if (isString(argument) || isPlainTemplate(argument)) return true
  if (argument.type === 'ConditionalExpression') return isString(argument.consequent) && isString(argument.alternate)
  if (argument.type === 'TemplateLiteral') return RELATIVE.test(argument.quasis[0].value.raw)
  let left = argument
  while (left.type === 'BinaryExpression' && left.operator === '+') left = left.left
  return left !== argument && isString(left) && RELATIVE.test(left.value)
}

/** What `import(` becomes: a function that gives its own file's `import()` to the loader, so a relative specifier resolves as it did. */
const LOADER = '(s,o)=>import("node:module").then((m)=>m.default[Symbol.for("orivon.module.import")]((a,b)=>{const t=b?.with?.type;return t==="json"?import(a,{with:{type:"json"}}):t==="css"?import(a,{with:{type:"css"}}):import(a)},s,o))'
const OPEN = `Reflect.apply(${LOADER},void 0,[`
const CLOSE = '])'

interface Change { readonly start: number, readonly end: number, readonly text: string }

/** From `import` to the `(` of its arguments. */
const OPENING = /import(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*\(/y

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
    changes.push({ start: literal.start, end: literal.end, text: `((globalThis[Symbol.for("orivon.module.hookModules")]??=new Map()).set(${text},()=>import(${text})),${text})` })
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

/**
 * The step. `skips` names the files left alone: the shim's own packages. A file is read by parsing it, TypeScript and
 * JSX as the JavaScript esbuild makes of them, so a string, a comment, a regular expression, a method or a signature
 * that only looks like a call is none; and a change that would leave a file that no longer parses is not made.
 */
export function runtimeImportStep (build: PluginBuild, skips: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => (NON_LITERAL_IMPORT.test(source) || REGISTERS.test(source)) && !skips(file),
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
      const changes = [...importChanges(text, nodes), ...await registerChanges(build, text, nodes, file)]
      if (changes.length === 0) return undefined
      const contents = apply(text, changes)
      if (parseJavaScript(contents) === undefined) return undefined
      return compiled === undefined ? contents : { contents, loader: compiled }
    }
  }
}
