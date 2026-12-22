// A step of the source pass (source-pass.ts): a file that names one of these words loads, before anything else it does,
// the module of the shim that serves the feature, so a bundle holds it exactly when its code asks. Like the plugin, this
// file is erasable TypeScript that imports only `node:` modules.

import type { PluginBuild, Loader } from 'esbuild'
import { afterPrologue } from './source-pass.ts'
import type { SourceStep } from './source-pass.ts'

/** The names the plugin resolves to this package's own modules (esbuild-plugin.ts), so an app file can import them from anywhere. */
export const FEATURE_MODULES = {
  'orivon-node-shim/builtins-all': 'polyfills/cjs-builtins-all.ts',
  'orivon-node-shim/builtins-sqlite': 'polyfills/cjs-builtins-sqlite.ts',
  'orivon-node-shim/addon': 'addon/index.ts',
  'orivon-node-shim/fs': 'fs/fs.ts',
  'orivon-node-shim/util': 'polyfills/util.ts',
  'orivon-node-shim/process-bindings': 'polyfills/process-bindings.ts',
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
  /** Under `modules: 'shared'` the runtime holds what these need, except a feature that records as the app's own code runs. */
  readonly inShared?: boolean
}

const FEATURES: readonly Feature[] = [
  { words: [/\bgetBuiltinModule\b/], modules: ['orivon-node-shim/builtins-all'] },
  { words: [/\bgetBuiltinModule\b/, /\bnode:sqlite\b/], modules: ['orivon-node-shim/builtins-sqlite'] },
  { words: [/\bdlopen\b/], modules: ['orivon-node-shim/addon'] },
  { words: [/\bloadEnvFile\b/], modules: ['orivon-node-shim/fs', 'orivon-node-shim/util'] },
  { words: [/\bprocess(?:(?:\?\.|\.)binding\b|(?:\?\.)?\[\s*(['"`])binding\1\s*\])/], modules: ['orivon-node-shim/process-bindings'] },
  { words: [/\bgetEventListeners\b/], modules: ['orivon-node-shim/event-target-listeners'], inShared: true },
  // Node's globals that a page's lack a member of (node-globals/). A shared runtime carries `perf_hooks` and `console`.
  { words: [/\b(?:MessageChannel|MessagePort|BroadcastChannel)\b/], modules: ['orivon-node-shim/global-ports'], inShared: true },
  { words: [/\bReadableStream\s*(?:\??\.\s*from\b|\[\s*['"`]from['"`]\s*\])/], modules: ['orivon-node-shim/global-stream-from'], inShared: true },
  { words: [/\bpromisify\b/, /\bset(?:Timeout|Immediate)\b/], modules: ['orivon-node-shim/global-timer-promises'], inShared: true },
  { words: [/\bperformance\s*\??\.\s*(?:timerify|eventLoopUtilization|nodeTiming|markResourceTiming)\b/], modules: ['orivon-node-shim/global-performance'] },
  { words: [/\bconsole\s*\??\.\s*Console\b/], modules: ['orivon-node-shim/global-console'] }
]

const wanted = (source: string, shared: boolean): readonly (keyof typeof FEATURE_MODULES)[] =>
  FEATURES.filter((feature) => (!shared || feature.inShared === true) && feature.words.every((word) => word.test(source))).flatMap((feature) => feature.modules)

/**
 * Whether esbuild reads `source` as an ES module, which is where an added `import` leaves it what it was: in any other
 * file an `import` would make it one and break `module.exports`, so the file gets a `require`. Undefined for a file
 * esbuild cannot parse alone, which is then left as it is.
 */
async function isModule (build: PluginBuild, source: string, loader: Loader): Promise<boolean | undefined> {
  try {
    const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: 'file' }, metafile: true, write: false, bundle: false, logLevel: 'silent' })
    return Object.values(built.metafile.inputs)[0]?.format === 'esm'
  } catch {
    return undefined
  }
}

/** `skip` says which files are the shim's own stand-ins, which need nothing added. */
export function namedFeaturesStep (build: PluginBuild, shared: boolean, skip: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => wanted(source, shared).length > 0 && !skip(file),
    apply: async (source, _file, loader) => {
      const module = await isModule(build, source, loader)
      if (module === undefined) return undefined
      const added = wanted(source, shared).map((name) => module ? `import ${JSON.stringify(name)};` : `require(${JSON.stringify(name)});`)
      return afterPrologue(source, added.join(''))
    }
  }
}
