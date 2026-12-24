// A step of the source pass (source-pass.ts): a file that names one of these words loads the module of the shim that
// serves the feature before it uses it, so a bundle holds it exactly when its code asks. The module reads `process` as
// it loads, so it is loaded after what the file loads first, which may be what installs `process`. Like the plugin, this
// file is erasable TypeScript that imports only `node:` modules.

import type { PluginBuild, Loader } from 'esbuild'
import { afterPrologue, nodesOf, parseJavaScript, toJavaScript } from './source-pass.ts'
import type { AnyNode, SourceStep } from './source-pass.ts'

/** The names the plugin resolves to this package's own modules (esbuild-plugin.ts), so an app file can import them from anywhere. */
export const FEATURE_MODULES = {
  'orivon-node-shim/builtins-all': 'polyfills/cjs-builtins-all.ts',
  'orivon-node-shim/builtins-sqlite': 'polyfills/cjs-builtins-sqlite.ts',
  'orivon-node-shim/addon': 'addon/index.ts',
  'orivon-node-shim/bundle-require': 'polyfills/bundle-require.ts',
  'orivon-node-shim/fs': 'fs/fs.ts',
  'orivon-node-shim/util': 'polyfills/util.ts',
  'orivon-node-shim/process-bindings': 'polyfills/process-bindings.ts',
  'orivon-node-shim/os-interfaces': 'polyfills/os-interfaces.ts',
  'orivon-node-shim/bare-globals': 'bare-globals.ts',
  'orivon-node-shim/bare-process-lite': 'bare-process-lite.ts',
  'orivon-node-shim/bare-buffer': 'bare-buffer.ts',
  'orivon-node-shim/event-target-listeners': 'polyfills/event-target-listeners.ts',
  'orivon-node-shim/global-ports': 'node-globals/ports.ts',
  'orivon-node-shim/global-stream-from': 'node-globals/stream-from.ts',
  'orivon-node-shim/global-timer-promises': 'node-globals/timer-promises.ts',
  'orivon-node-shim/global-performance': 'node-globals/performance.ts',
  'orivon-node-shim/global-console': 'node-globals/console.ts',
  'orivon-node-shim/global-compression': 'node-globals/compression.ts'
} as const

interface Feature {
  readonly words: readonly RegExp[]
  readonly modules: readonly (keyof typeof FEATURE_MODULES)[]
  /**
   * It records what the app's own code does as that code runs, or puts Node's members on a global that code reads, so it loads before all of it, and under
   * `modules: 'shared'`, where the runtime holds what the others need, it is still added.
   */
  readonly records?: boolean
}

const FEATURES: readonly Feature[] = [
  { words: [/\bgetBuiltinModule\b/], modules: ['orivon-node-shim/builtins-all'] },
  { words: [/\bgetBuiltinModule\b/, /\bnode:sqlite\b/], modules: ['orivon-node-shim/builtins-sqlite'] },
  { words: [/\bdlopen\b/], modules: ['orivon-node-shim/addon'] },
  { words: [/\bloadEnvFile\b/], modules: ['orivon-node-shim/fs', 'orivon-node-shim/util'] },
  { words: [/\bprocess(?:(?:\?\.|\.)binding\b|(?:\?\.)?\[\s*(['"`])binding\1\s*\])/], modules: ['orivon-node-shim/process-bindings'] },
  // Asked as the program starts, so under a shared runtime too, which cannot know which app names it.
  { words: [/\bnetworkInterfaces\b/, /(['"`])(?:node:)?os\1/], modules: ['orivon-node-shim/os-interfaces'], records: true },
  { words: [/\bgetEventListeners\b/], modules: ['orivon-node-shim/event-target-listeners'], records: true },
  // Node's globals that a page's lack a member of (node-globals/). A shared runtime carries `perf_hooks` and `console`.
  { words: [/\b(?:MessageChannel|MessagePort|BroadcastChannel)\b/], modules: ['orivon-node-shim/global-ports'], records: true },
  { words: [/\bReadableStream\s*(?:\??\.\s*from\b|\[\s*['"`]from['"`]\s*\])/], modules: ['orivon-node-shim/global-stream-from'], records: true },
  { words: [/\bpromisify\b/, /\bset(?:Timeout|Immediate)\b/], modules: ['orivon-node-shim/global-timer-promises'], records: true },
  { words: [/\bperformance\s*\??\.\s*(?:timerify|eventLoopUtilization|nodeTiming|markResourceTiming)\b/], modules: ['orivon-node-shim/global-performance'] },
  { words: [/\bconsole\s*\??\.\s*Console\b/], modules: ['orivon-node-shim/global-console'] }
]

const wanted = (source: string, shared: boolean): readonly Feature[] =>
  FEATURES.filter((feature) => (!shared || feature.records === true) && feature.words.every((word) => word.test(source)))

/**
 * Whether esbuild reads `source` as an ES module, which is where an added `import` leaves it what it was: in any other
 * file an `import` would make it one and break `module.exports`. Undefined for a file esbuild cannot parse alone.
 */
async function isModule (build: PluginBuild, source: string, loader: Loader): Promise<boolean | undefined> {
  try {
    const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: 'file' }, metafile: true, write: false, bundle: false, logLevel: 'silent' })
    return Object.values(built.metafile.inputs)[0]?.format === 'esm'
  } catch {
    return undefined
  }
}

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

/** Whether the file binds the name `require` itself, so that no call written into it reaches the build's `require`. */
function declaresRequire (program: AnyNode): boolean {
  const named = (node: AnyNode | null | undefined): boolean => node?.name === 'require'
  const top = (program.body as AnyNode[]).some((statement) => {
    const node = (statement.declaration ?? statement) as AnyNode
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') return named(node.id)
    return node.type === 'VariableDeclaration' && (node.declarations as AnyNode[]).some((one) => named(one.id))
  })
  // A `var` in a block belongs to the whole file too.
  const stack = [...program.body as AnyNode[]]
  for (let node = stack.pop(); node !== undefined && !top; node = stack.pop()) {
    if (FUNCTIONS.has(node.type)) continue
    if (node.type === 'VariableDeclaration' && node.kind === 'var' && (node.declarations as AnyNode[]).some((one) => named(one.id))) return true
    for (const key in node) {
      const value = node[key] as unknown
      for (const item of Array.isArray(value) ? value : [value]) if (typeof (item as AnyNode | null)?.type === 'string') stack.push(item as AnyNode)
    }
  }
  return top
}

const requires = (statement: AnyNode): boolean => {
  if (FUNCTIONS.has(statement.type)) return false
  return [...nodesOf(statement)].some((node) => node.type === 'CallExpression' && node.callee.name === 'require' && node.arguments[0]?.type === 'Literal')
}

/**
 * Where in a file the features' modules are loaded: before the first statement that names one of their words, so that
 * what the file requires and runs ahead of it comes first. A function declaration is hoisted and may be called from
 * anywhere above, so with one that names a word they are loaded after the last `require` ahead instead. Undefined for
 * the file's start.
 */
function loadPoint (source: string, program: AnyNode, words: readonly RegExp[]): number | undefined {
  let lastRequire: number | undefined
  let hoisted = false
  for (const statement of program.body as AnyNode[]) {
    if (statement.type === 'ImportDeclaration') continue
    const node = (statement.declaration ?? statement) as AnyNode
    const names = words.some((word) => word.test(source.slice(statement.start, statement.end)))
    if (node.type === 'FunctionDeclaration') hoisted ||= names
    else if (names) return hoisted ? lastRequire : statement.start
    if (requires(statement)) lastRequire = statement.end
  }
  return lastRequire
}

const DECLARES_REQUIRE = /\b(?:var|let|const|function|class)\s+require\b/

/** `skip` says which files are the shim's own stand-ins, which need nothing added. */
export function namedFeaturesStep (build: PluginBuild, shared: boolean, skip: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => wanted(source, shared).length > 0 && !skip(file),
    apply: async (source, file, loader) => {
      const features = wanted(source, shared)
      const module = await isModule(build, source, loader)
      if (module === undefined) return undefined
      let text = source
      if (loader !== 'js') text = await toJavaScript(build, source, file, loader)
      const program = parseJavaScript(text)
      const own = program !== undefined && DECLARES_REQUIRE.test(text) && declaresRequire(program)
      const load = (name: string): string => `require(${JSON.stringify(name)});`
      const early = features.filter((feature) => feature.records === true).flatMap((feature) => feature.modules)
      const late = features.filter((feature) => feature.records !== true)
      const modules = late.flatMap((feature) => feature.modules)
      let first = early.map((name) => module ? `import ${JSON.stringify(name)};` : load(name)).join('')
      let contents = text
      if (own && module) {
        // An `import` at the file's end still runs before its body, after the file's own imports.
        contents = `${contents}\n;${modules.map((name) => `import ${JSON.stringify(name)};`).join('')}`
      } else if (own) {
        // The file's `require` is its own inside a function, and the build's outside it.
        const body = afterPrologue(contents, `${modules.map(load).join('')};(function(){`)
        contents = `${body}\n}).call(this);`
      } else if (modules.length > 0) {
        const at = program === undefined ? undefined : loadPoint(text, program, late.flatMap((feature) => feature.words))
        if (at === undefined) first += modules.map(load).join('')
        else contents = `${text.slice(0, at)};${modules.map(load).join('')}${text.slice(at)}`
      }
      if (first !== '') contents = afterPrologue(contents, first)
      return loader === 'js' ? contents : { contents, loader: 'js' }
    }
  }
}
