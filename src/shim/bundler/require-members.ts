// What a CommonJS file does with `require` beside calling a literal request, which esbuild leaves to a stand-in that
// throws: a request made at run time, `require.resolve`, `resolve.paths`, `cache` and `extensions`. Each becomes a
// member of the file's own `require` (polyfills/bundle-require.ts), and a `require.resolve` of one string carries the
// file it names, so that `require` of the path it answers is the bundled module. A file that runs apart from the page
// (apart.ts) is named and not carried.
//
// A program that reads `require.cache` needs more: an entry it deletes has to run again, which esbuild's one-time
// wrapper cannot do. In a build whose files read it, each CommonJS file is wrapped in a factory the cache runs, and a
// literal `require` of such a file reads it from the cache. A build that names none of this is left as it was.
//
// Node also gives a CommonJS module two things esbuild's wrapper does not. A direct `eval` of a string that names
// `require` sees the module's own. And a file that names `module.paths`, `filename`, `id`, `path`, `loaded`, `children`
// or `require` is run as a `Module` of its own, as above, whose literal requires are its children.
//
// Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import { readFileSync, statSync } from 'node:fs'
import { builtinModules, createRequire } from 'node:module'
import { dirname, extname, resolve } from 'node:path'
import type { PluginBuild } from 'esbuild'
import { entryFiles, isEsm, OWN_MODULE } from './program-identity.ts'
import type { PlaceOf } from './program-identity.ts'
import { esbuildBundles } from './runtime-imports.ts'
import type { ReplacedPackages } from './replace.ts'
import { maskSource } from './source-mask.ts'
import { afterPrologue, nodesOf, parseJavaScript, toJavaScript } from './source-pass.ts'
import type { AnyNode, SourceStep } from './source-pass.ts'

const HELPER = '__orivonRequireOf'
const RUNTIME = 'orivon-node-shim/bundle-require'
const BUILTINS = new Set(builtinModules)
/** A request at run time, or a member of `require` the stand-in does not have. */
const WANTS = /(?<![\w$.])require\s*(?:\(\s*(?!(?:'[^'\n]*'|"[^"\n]*")\s*\))|\.\s*(?:resolve|cache|extensions)(?![\w$])|\[\s*['"](?:resolve|cache|extensions)['"])/
/** An `eval` of a string that names `require`, which the module's wrapper gives in Node. */
const EVAL_REQUIRE = /(?<![\w$.])eval\s*\(\s*(['"`])(?:(?!\1)[^\n])*?(?<![\w$.])require(?![\w$])/
/** One that compares `require.main`, which answers for a module only where it is a `Module` of its own. */
const EVAL_MAIN = /(?<![\w$.])eval\s*\(\s*(['"`])(?:(?!\1)[^\n])*?(?<![\w$.])require\s*\.\s*main(?![\w$])/
/** An `eval` of a string that names the module's `__dirname` or `__filename`. */
const EVAL_FILE = /(?<![\w$.])eval\s*\(\s*(['"`])(?:(?!\1)[^\n])*?(?<![\w$.])__(?:dirname|filename)(?![\w$])/
const NAMES_FILE = /(?<![\w$.])__(?:dirname|filename)(?![\w$])/
/** A field of `module` that esbuild's own module object, `{ exports }`, does not have. */
const MODULE_FIELDS = /(?<![\w$.])module\s*\.\s*(?:paths|filename|id|path|loaded|children|require)(?![\w$])|\{[^{}]*\}\s*=\s*module(?![\w$.])/g
const META_RESOLVE = /(?:import\s*\.\s*meta|__orivonImportMeta)\s*\.\s*resolve\s*\(/
const READS_CACHE = /(?<![\w$.])require\s*(?:\.\s*cache(?![\w$])|\[\s*['"]cache['"]\s*\])/g
/** A request written as a string, in any of the forms that name a file. */
const REQUESTS = /(?:(?<![\w$.])(?:require(?:\s*\.\s*resolve)?|import)\s*\(\s*|(?<![\w$.])(?:from|import)\s+)(['"])([^'"\\\n]+)\1/g
/** A `require` made by `createRequire`, whose `resolve` of one string is bundled as the file's own is. */
const CREATED_RESOLVE = /createRequire[\s\S]*?\.\s*resolve\s*\(/
/** A package, a file of one, or a file beside the one that asks, as `require` names it. */
const REQUEST_NAME = /^(?:\.{1,2}\/|@[a-z0-9~-][\w.~-]*\/)?[a-z0-9~-][\w.~-]*(?:\/[\w.~-]+)*$/i
/** What esbuild loads as code or data, so that a `require` of it can be written into the bundle. */
const LOADABLE = new Set(['.js', '.cjs', '.json', '.ts', '.cts', '.jsx', '.tsx'])

const isFile = (path: string): boolean => {
  try { return statSync(path).isFile() } catch { return false }
}

/** Where `request` leads from `file`, as Node finds it, with the extensions a source file may leave out. */
function nodeResolve (request: string, file: string): string | undefined {
  if (request.startsWith('.')) {
    const base = resolve(dirname(file), request)
    const tried = ['', '.js', '.ts', '.mjs', '.cjs', '.jsx', '.tsx', '.json', '/index.js', '/index.ts'].map((extension) => base + extension)
    return tried.find(isFile)
  }
  try {
    const found = createRequire(file).resolve(request)
    return isFile(found) ? found : undefined
  } catch {
    return undefined
  }
}

/** Whether a file the program is made of reads `require.cache`: the files its strings name, from the entry points. */
function programReadsCache (entries: ReadonlySet<string>, shimTree: (file: string) => boolean, apart: (file: string) => boolean): boolean {
  const seen = new Set(entries)
  for (const file of seen) {
    let source: string
    try { source = readFileSync(file, 'utf8') } catch { continue }
    const reads = [...source.matchAll(READS_CACHE)]
    if (reads.length > 0) {
      const mask = maskSource(source)
      if (reads.some((read) => mask[read.index] !== ' ')) return true
    }
    for (const match of source.matchAll(REQUESTS)) {
      const found = BUILTINS.has(match[2] as string) || (match[2] as string).startsWith('node:') ? undefined : nodeResolve(match[2] as string, file)
      if (found !== undefined && /\.[cm]?[jt]sx?$/.test(found) && !shimTree(found) && !apart(found)) seen.add(found)
    }
  }
  return false
}

interface Change { readonly start: number, readonly end: number, readonly text: string }

/** What a file is made of beside its changes: `head` is run before it. */
interface Rewritten { readonly changes: Change[], readonly head: string }

const stringOf = (node: AnyNode | undefined): string | undefined =>
  node?.type === 'Literal' && typeof node.value === 'string'
    ? node.value
    : node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked as string : undefined

/** Whether the code, outside its strings and comments, names a field of `module` of a wrapped file. */
const namesModuleFields = (source: string, mask: string): boolean => [...source.matchAll(MODULE_FIELDS)].some((match) => mask[match.index] !== ' ')

/** `eval('require')`, whose value is the module's `require`. */
const evalOfRequire = (node: AnyNode): boolean =>
  (node.callee as AnyNode).type === 'Identifier' && (node.callee as AnyNode).name === 'eval' && (node.arguments as AnyNode[]).length === 1 && stringOf(node.arguments[0] as AnyNode) === 'require'

/** Whether the file has a `require` of its own, which is then not the one this is about. */
function declaresRequire (nodes: readonly AnyNode[]): boolean {
  const names = (node: AnyNode | null | undefined): boolean =>
    node !== null && node !== undefined && ((node.type === 'Identifier' && node.name === 'require') ||
      (node.type === 'AssignmentPattern' && names(node.left as AnyNode)) || (node.type === 'RestElement' && names(node.argument as AnyNode)))
  return nodes.some((node) =>
    ((node.type === 'VariableDeclarator' || node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') && names(node.id as AnyNode)) ||
    (/Function/.test(node.type) && (node.params as AnyNode[]).some(names)) ||
    (node.type === 'CatchClause' && names(node.param as AnyNode | null)) ||
    ((node.type === 'ImportSpecifier' || node.type === 'ImportDefaultSpecifier') && names(node.local as AnyNode)))
}

export function requireMembersStep (build: PluginBuild, placeOf: PlaceOf, packageSources: string, shimTree: (file: string) => boolean, replaced: ReplacedPackages, apart: (file: string) => boolean): SourceStep {
  /** A module that stands in for a package: the shim's, or one the build gave. */
  const own = (file: string): boolean => shimTree(file) || replaced.holds(file)
  let cached = false
  let entries = entryFiles(build, packageSources)
  build.onStart(() => {
    entries = entryFiles(build, packageSources)
    cached = build.initialOptions.bundle === true && programReadsCache(entries, shimTree, apart)
  })
  /** The path a module is kept under. The program's own is the one `require.main` has. */
  const idOf = (file: string): string => entries.has(file) ? placeOf(file).filename : placeOf(file).id

  /** The file the build bundles for `request` made from `file`, if it is one it can write a `require` of. */
  const bundledFile = async (request: string, file: string, kind: 'require-call' | 'require-resolve'): Promise<string | undefined> => {
    if (BUILTINS.has(request) || request.startsWith('node:') || request.endsWith('.node')) return undefined
    const found = await build.resolve(request, { kind, resolveDir: dirname(file), importer: file, namespace: 'file' })
    return found.errors.length === 0 && !found.external && found.namespace === 'file' && isFile(found.path) ? found.path : undefined
  }

  /**
   * The file whose path `request` is known by, for the bundled file `target`: itself, but for a package a module of the
   * shim's or of the build's answers, where it is the installed package's, as in Node, and nothing where none is installed.
   */
  const namedFile = (target: string, request: string, file: string): string | undefined =>
    own(target) && !own(file) ? nodeResolve(request, file) : target

  /** `import.meta.resolve` of a builtin or a package, which the page's own cannot answer. */
  const metaChanges = async (source: string, mask: string, file: string): Promise<Change[]> => {
    const changes: Change[] = []
    for (const match of mask.matchAll(new RegExp(`(?<![\\w$.])${META_RESOLVE.source}`, 'g'))) {
      const call = /^\s*(['"])([^'"\\\n]+)\1\s*\)/.exec(source.slice(match.index + match[0].length))
      const request = call?.[2]
      if (call === null || request === undefined || /^(?:\.{0,2}\/|[a-z][a-z0-9+.-]+:)/i.test(request)) continue
      const builtin = BUILTINS.has(request)
      const held = builtin ? undefined : await bundledFile(request, file, 'require-resolve')
      const target = held === undefined ? undefined : namedFile(held, request, file)
      if (!builtin && target === undefined) continue
      const end = match.index + match[0].length + call[0].length
      const lines = source.slice(match.index, end).replace(/[^\n]/g, '')
      changes.push({ start: match.index, end, text: `(${builtin ? JSON.stringify(`node:${request}`) : placeOf(target as string).url}${lines})` })
    }
    return changes
  }

  /**
   * The bundled form of a `resolve` of one string, which `call` is, or nothing where the build has no file for it. A
   * second argument is left where it is, so that what is rewritten inside it stays rewritten.
   */
  const resolvedChanges = async (call: AnyNode, request: string, source: string, file: string): Promise<Change[]> => {
    const target = await bundledFile(request, file, 'require-resolve')
    const named = target === undefined ? undefined : namedFile(target, request, file)
    if (target === undefined || named === undefined) return []
    const path = idOf(named)
    const given = (call.arguments as AnyNode[])[1]
    const lines = (from: number, to: number): string => source.slice(from, to).replace(/[^\n]/g, '')
    const answer = LOADABLE.has(extname(target)) && !apart(target)
      ? `${HELPER}.known(${path}, () => require(${JSON.stringify(request)})${lines(call.start, given?.start ?? call.end)})`
      : `${apart(target) ? 'String' : ''}(${path}${lines(call.start, given?.start ?? call.end)})`
    if (given === undefined) return [{ start: call.start, end: call.end, text: answer }]
    return [
      { start: call.start, end: given.start, text: `${HELPER}.within(${answer}, ${JSON.stringify(request)}, ` },
      { start: given.end, end: call.end, text: `${lines(given.end, call.end)})` }
    ]
  }

  /**
   * What a file that hands `require.resolve` on may ask it for, as the members of an object: each request the file gives a
   * call as its first argument that the build finds a file for. Its path is answered, and nothing of it is bundled.
   */
  const requestsNamed = async (nodes: readonly AnyNode[], file: string): Promise<string> => {
    const members = new Map<string, string>()
    for (const node of nodes) {
      const request = node.type === 'CallExpression' ? stringOf((node.arguments as AnyNode[])[0]) : undefined
      if (request === undefined || members.has(request) || !REQUEST_NAME.test(request)) continue
      const target = await bundledFile(request, file, 'require-resolve')
      const named = target === undefined ? undefined : namedFile(target, request, file)
      if (named !== undefined) members.set(request, idOf(named))
    }
    return [...members].map(([request, path]) => `${JSON.stringify(request)}: ${path}`).join(', ')
  }

  /**
   * Statements that hand the bundle the modules a file with a computed `require` names in its data, such as the list a loop
   * requires one by one: each relative path that is no argument of a call, since a call may name the script of a child.
   */
  const listedModules = async (nodes: readonly AnyNode[], source: string, file: string): Promise<string> => {
    const given = new Set(nodes.flatMap((node) => node.type === 'CallExpression' || node.type === 'NewExpression' ? node.arguments as AnyNode[] : []))
    const listed = new Map<string, string>()
    for (const node of nodes) {
      const request = given.has(node) ? undefined : stringOf(node)
      if (request === undefined || !/^\.{1,2}\//.test(request)) continue
      const target = await bundledFile(request, file, 'require-call')
      if (target === undefined || target === file || !LOADABLE.has(extname(target)) || own(target) || apart(target)) continue
      listed.set(placeOf(target).filename, request)
    }
    return [...listed].map(([path, request]) => `${HELPER}.known(${path}, () => require(${JSON.stringify(request)}));`).join('')
  }

  /** The `resolve` calls of the `require`s a file makes with `createRequire`, by any name but `require` itself. */
  const createdChanges = async (source: string, file: string): Promise<Change[]> => {
    const program = parseJavaScript(source)
    if (program === undefined) return []
    const nodes = [...nodesOf(program)]
    const made = new Set(nodes.filter((node) => node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.id.name !== 'require' &&
      node.init?.type === 'CallExpression' && /createRequire/.test(source.slice(node.init.callee.start, node.init.callee.end))).map((node) => node.id.name as string))
    const changes: Change[] = []
    for (const node of nodes) {
      const callee = node.type === 'CallExpression' ? node.callee as AnyNode : undefined
      const request = stringOf((node.arguments as AnyNode[] | undefined)?.[0])
      if (callee?.type !== 'MemberExpression' || callee.computed === true || callee.property.name !== 'resolve' ||
        !made.has(callee.object.name) || request === undefined || node.arguments.length > 2) continue
      changes.push(...await resolvedChanges(node, request, source, file))
    }
    return changes
  }

  const requireChanges = async (source: string, file: string, wrap: boolean, ownModule: boolean): Promise<Rewritten | undefined> => {
    const program = parseJavaScript(source)
    if (program === undefined) return undefined
    const nodes = [...nodesOf(program)]
    if (declaresRequire(nodes)) return undefined
    const changes: Change[] = []
    const handled = new Set<AnyNode>()
    let computed = false
    const isRequire = (node: AnyNode): boolean => node.type === 'Identifier' && node.name === 'require'
    const member = (node: AnyNode): string | undefined =>
      node.type === 'MemberExpression' && isRequire(node.object as AnyNode) ? (node.computed === true ? stringOf(node.property as AnyNode) : node.property.name as string) : undefined
    const replace = (node: AnyNode, text: string): void => { changes.push({ start: node.start, end: node.end, text }) }
    const insert = (at: number, text: string): void => { changes.push({ start: at, end: at, text }) }
    /** Makes what a literal call loads a child of the module, where the build wraps files. */
    const child = async (call: AnyNode, request: string): Promise<void> => {
      if (!wrap) return
      const target = await bundledFile(request, file, 'require-call')
      if (target === undefined || extname(target) === '.json' || shimTree(target)) return
      insert(call.start, `${HELPER}.use(`)
      insert(call.end, `, ${idOf(target)}, module)`)
    }
    // Outer nodes first, so a call claims the member expression it is made of before that one is met.
    for (const node of nodes.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (node.type === 'CallExpression') {
        const callee = node.callee as AnyNode
        const argument = (node.arguments as AnyNode[])[0]
        const request = stringOf(argument)
        if (callee.type === 'CallExpression' && request !== undefined && evalOfRequire(callee)) {
          // `eval('require')('name')` is a literal request, which the build bundles.
          replace(callee, 'require')
          handled.add(callee)
          await child(node, request)
          continue
        }
        if (handled.has(node)) continue
        const ofModule = !ownModule && callee.type === 'MemberExpression' && callee.computed !== true && callee.object.name === 'module' && callee.property.name === 'require'
        if ((isRequire(callee) || ofModule) && argument !== undefined) {
          if (request === undefined) {
            if (ofModule || !esbuildBundles(argument)) {
              computed = true
              replace(callee, `${HELPER}.require`)
            }
          } else {
            if (ofModule) replace(callee, 'require')
            await child(node, request)
          }
        } else if (callee.type === 'Identifier' && callee.name === 'eval' && node.arguments.length === 1 && request !== undefined &&
          /(?<![\w$.])require(?![\w$])/.test(request) && !/(?<![\w$.])var\s/.test(request)) {
          // The parameter is what the string's `require` names; a name, not `(`, leads, so no line before it is called.
          insert(node.start, `${HELPER}.seen((require) => `)
          insert(node.end, ')')
        } else if (callee.type === 'Identifier' && callee.name === 'eval' && node.arguments.length === 1 && request !== undefined &&
          NAMES_FILE.test(request) && !/(?<![\w$.])var\s/.test(request)) {
          // esbuild writes `__dirname` and `__filename` into the code, which a string run by `eval` is not.
          const own = placeOf(file)
          insert(node.start, '((__dirname, __filename) => ')
          insert(node.end, `)(${own.dirname}, ${own.filename})`)
        } else if (member(callee) === 'resolve' && request !== undefined && node.arguments.length <= 2) {
          const found = await resolvedChanges(node, request, source, file)
          if (found.length === 0) continue
          handled.add(callee)
          changes.push(...found)
        }
      } else if (!handled.has(node) && ['resolve', 'cache', 'extensions'].includes(member(node) ?? '')) {
        const requests = member(node) === 'resolve' ? await requestsNamed(nodes, file) : ''
        replace(node.object as AnyNode, requests === '' ? `${HELPER}.require` : `${HELPER}.naming({ ${requests} })`)
      }
    }
    return { changes, head: computed ? await listedModules(nodes, source, file) : '' }
  }

  return {
    wants: (source) => build.initialOptions.bundle === true && (cached || WANTS.test(source) || EVAL_REQUIRE.test(source) || EVAL_FILE.test(source) || source.search(MODULE_FIELDS) !== -1 || META_RESOLVE.test(source) || CREATED_RESOLVE.test(source)),
    apply: async (source, file, loader) => {
      if (shimTree(file) || extname(file) === '.json') return undefined
      const compiled = loader === 'js' ? source : await toJavaScript(build, source, file, loader)
      const mask = maskSource(compiled)
      const esm = isEsm(mask, file)
      const ownModule = OWN_MODULE.test(mask)
      const wrap = !esm && (cached || namesModuleFields(compiled, mask) || EVAL_MAIN.test(compiled)) && !ownModule && !/\b(?:const|let|class)\s+exports(?![\w$])/.test(mask)
      const changes = await metaChanges(compiled, mask, file)
      const own = !esm && (wrap || WANTS.test(compiled) || EVAL_REQUIRE.test(compiled) || EVAL_FILE.test(compiled)) ? await requireChanges(compiled, file, wrap, ownModule) : undefined
      changes.push(...own?.changes ?? [])
      if (CREATED_RESOLVE.test(compiled)) changes.push(...await createdChanges(compiled, file))
      const usesHelper = changes.some((change) => change.text.includes(HELPER))
      const wraps = wrap && parseJavaScript(compiled) !== undefined
      if (changes.length === 0 && !wraps) return undefined
      let contents = compiled
      for (const change of changes.sort((a, b) => b.start - a.start || b.end - a.end)) contents = contents.slice(0, change.start) + change.text + contents.slice(change.end)
      const head = `var ${HELPER} = require(${JSON.stringify(RUNTIME)}).bundleRequire(${placeOf(file).filename});${own?.head ?? ''}`
      if (wraps) contents = `${head}module.exports = ${HELPER}.define(${idOf(file)}, module, function (exports, module) {${contents.replace(/^#!/, '//')}\n})`
      else if (usesHelper) contents = afterPrologue(contents, head)
      return { contents, loader: 'js' }
    }
  }

}
