// A module of the shim or of its dependencies that reads one of Node's globals is given `../bare-globals.ts` first,
// which installs them in a realm that has none. Like the plugin, this file is erasable TypeScript that imports only
// `node:` modules.

import type { Loader, PluginBuild } from 'esbuild'
import { afterPrologue } from './source-pass.ts'
import type { SourceStep } from './source-pass.ts'

export const BARE_GLOBALS = 'orivon-node-shim/bare-globals'
const NAMES = ['global', 'process', 'Buffer', 'setImmediate', 'clearImmediate'] as const
const MENTIONED = new RegExp(`\\b(?:${NAMES.join('|')})\\b`)
const PROBES: Record<string, string> = Object.fromEntries(NAMES.map((name) => [name, `__orivon_shim_bare_${name}`]))
/** Written out in full, which `define` of the bare name does not reach. */
const WRITTEN_OUT = /\b(?:globalThis|self)\??\.(?:process|Buffer|setImmediate)\b/

/** What each source came out as: one file is in many builds of a process, and esbuild reads it twice to answer. */
const answers = new Map<string, Promise<string | undefined>>()

/**
 * `source`, with the import where it reads a global; undefined where it reads none, or esbuild cannot read it. `module`
 * says a file is known to be an ES module; without it esbuild is asked, which is a build of its own.
 */
export async function withBareGlobals (build: PluginBuild, source: string, loader: Loader, module?: true): Promise<string | undefined> {
  if (!MENTIONED.test(source)) return undefined
  const key = `${loader}\0${source}`
  let answer = answers.get(key)
  if (answer === undefined) {
    answer = readAnswer(build, source, loader, module)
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

async function readAnswer (build: PluginBuild, source: string, loader: Loader, known?: true): Promise<string | undefined> {
  const { code } = await build.esbuild.transform(source, { loader, define: PROBES, logLevel: 'silent' })
  if (!WRITTEN_OUT.test(code) && !Object.values(PROBES).some((probe) => code.includes(probe))) return undefined
  const module = known ?? await isModule(build, source, loader)
  return afterPrologue(source, module ? `import ${JSON.stringify(BARE_GLOBALS)};` : `require(${JSON.stringify(BARE_GLOBALS)});`)
}

async function isModule (build: PluginBuild, source: string, loader: Loader): Promise<boolean> {
  const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: 'file' }, metafile: true, write: false, bundle: false, logLevel: 'silent' })
  return Object.values(built.metafile.inputs)[0]?.format === 'esm'
}

/** The step for the dependencies' files; the shim's own TypeScript is given the import where the plugin compiles it. */
export function bareGlobalsStep (build: PluginBuild, isShimTree: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => MENTIONED.test(source) && isShimTree(file),
    apply: async (source, _file, loader) => await withBareGlobals(build, source, loader)
  }
}
