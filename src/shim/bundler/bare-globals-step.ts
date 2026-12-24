// A module of the shim or of its dependencies that reads one of Node's globals is given what installs them in a realm
// that has none, ahead of itself: `../bare-buffer.ts` for `Buffer`, and for the rest `../bare-globals.ts`, the whole
// process, or `../bare-process-lite.ts` for the modules listed below, which ask little of it. Like the plugin, this file
// is erasable TypeScript that imports only `node:` modules.

import type { Loader, PluginBuild } from 'esbuild'
import { afterPrologue } from './source-pass.ts'
import type { SourceStep } from './source-pass.ts'

export const BARE_GLOBALS = 'orivon-node-shim/bare-globals'
export const BARE_PROCESS_LITE = 'orivon-node-shim/bare-process-lite'
export const BARE_BUFFER = 'orivon-node-shim/bare-buffer'
/** The three files that install, which are given nothing themselves. */
export const INSTALLERS = /bare-(?:globals|process-lite|buffer)\.ts$/

/**
 * The modules a small page's bundle is made of (`path`, `url`, `util`, `events`, `assert` and their like). Each asks of
 * `process` only what the lite one has: the working folder, the environment, a tick, a warning, the two output streams.
 * A module that comes to need more leaves this list; tests/bare-small-modules.test.ts runs them on the lite one.
 */
const LITE_MODULES = [
  'arg-errors', 'uncaught', 'polyfills/path-node', 'polyfills/buffer', 'polyfills/buffer-call', 'polyfills/url-legacy',
  'polyfills/async-resource', 'polyfills/deep-equal', 'polyfills/events-emitter', 'polyfills/timers-promises',
  'polyfills/util-callbackify', 'polyfills/util-debuglog', 'polyfills/util-deprecate', 'polyfills/util-inspect',
  'polyfills/util-parse-args', 'polyfills/util-style', 'polyfills/assert/assertion-error', 'polyfills/assert/call-tracker',
  'polyfills/assert/equality'
].map((name) => `/src/shim/${name}.ts`).concat(['/minimatch/dist/esm/index.js', '/available-typed-arrays/index.js', '/which-typed-array/index.js', '/util/util.js'])
/** Reads `Buffer` only to compare with one it is handed. */
const NEEDS_NO_BUFFER = '/src/shim/polyfills/deep-equal.ts'

const NAMES = ['global', 'process', 'Buffer', 'setImmediate', 'clearImmediate'] as const
const MENTIONED = new RegExp(`\\b(?:${NAMES.join('|')})\\b`)
const PROBES: Record<string, string> = Object.fromEntries(NAMES.map((name) => [name, `__orivon_shim_bare_${name}`]))
/** Written out in full, which `define` of the bare name does not reach. */
const WRITTEN_OUT = /\b(?:globalThis|self)\??\.(process|Buffer|setImmediate)\b/g

/** What each source came out as: one file is in many builds of a process, and esbuild reads it twice to answer. */
const answers = new Map<string, Promise<string | undefined>>()

/**
 * `source`, with the imports where it reads a global; undefined where it reads none, or esbuild cannot read it. `file` is
 * its path, and `module`
 * says a file is known to be an ES module; without it esbuild is asked, which is a build of its own.
 */
export async function withBareGlobals (build: PluginBuild, source: string, loader: Loader, file: string, module?: true): Promise<string | undefined> {
  if (!MENTIONED.test(source)) return undefined
  const path = file.replaceAll('\\', '/')
  const lite = LITE_MODULES.some((end) => path.endsWith(end))
  const noBuffer = path.endsWith(NEEDS_NO_BUFFER)
  const key = `${loader}\0${String(lite)}${String(noBuffer)}\0${source}`
  let answer = answers.get(key)
  if (answer === undefined) {
    answer = readAnswer(build, source, loader, lite, noBuffer, module)
    answers.set(key, answer)
  }
  try {
    return await answer
  } catch {
    // Not kept: an esbuild that was stopped fails here too, and the next build has one that runs.
    answers.delete(key)
    return undefined
  }
}

async function readAnswer (build: PluginBuild, source: string, loader: Loader, lite: boolean, noBuffer: boolean, known?: true): Promise<string | undefined> {
  const { code } = await build.esbuild.transform(source, { loader, define: PROBES, logLevel: 'silent' })
  const read = new Set<string>(NAMES.filter((name) => code.includes(PROBES[name]!)))
  for (const [, name] of code.matchAll(WRITTEN_OUT)) read.add(name!)
  const buffer = read.delete('Buffer') && !noBuffer
  const wanted = [...read.size === 0 ? [] : [lite ? BARE_PROCESS_LITE : BARE_GLOBALS], ...buffer ? [BARE_BUFFER] : []]
  if (wanted.length === 0) return undefined
  const module = known ?? await isModule(build, source, loader)
  return afterPrologue(source, wanted.map((name) => module ? `import ${JSON.stringify(name)};` : `require(${JSON.stringify(name)});`).join(''))
}

async function isModule (build: PluginBuild, source: string, loader: Loader): Promise<boolean> {
  const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: 'file' }, metafile: true, write: false, bundle: false, logLevel: 'silent' })
  return Object.values(built.metafile.inputs)[0]?.format === 'esm'
}

/** The step for the dependencies' files; the shim's own TypeScript is given the import where the plugin compiles it. */
export function bareGlobalsStep (build: PluginBuild, isShimTree: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => MENTIONED.test(source) && isShimTree(file),
    apply: async (source, file, loader) => await withBareGlobals(build, source, loader, file)
  }
}
