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

/** `source`, with the import where it reads a global; undefined where it reads none, or esbuild cannot read it. */
export async function withBareGlobals (build: PluginBuild, source: string, loader: Loader): Promise<string | undefined> {
  if (!MENTIONED.test(source)) return undefined
  try {
    const { code } = await build.esbuild.transform(source, { loader, define: PROBES, logLevel: 'silent' })
    if (!WRITTEN_OUT.test(code) && !Object.values(PROBES).some((probe) => code.includes(probe))) return undefined
    const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: 'file' }, metafile: true, write: false, bundle: false, logLevel: 'silent' })
    const module = Object.values(built.metafile.inputs)[0]?.format === 'esm'
    return afterPrologue(source, module ? `import ${JSON.stringify(BARE_GLOBALS)};` : `require(${JSON.stringify(BARE_GLOBALS)});`)
  } catch {
    return undefined
  }
}

/** The step for the dependencies' files; the shim's own TypeScript is given the import where the plugin compiles it. */
export function bareGlobalsStep (build: PluginBuild, isShimTree: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => MENTIONED.test(source) && isShimTree(file),
    apply: async (source, _file, loader) => await withBareGlobals(build, source, loader)
  }
}
