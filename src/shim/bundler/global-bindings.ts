// A source step: a file that names `brotli` and reads the global `CompressionStream` or `DecompressionStream` gets the
// shim's one that takes it, bound in that file alone, so the page's classes stay as they are. A name the file declares
// itself is left to it. Like the plugin, this file is erasable TypeScript that imports only `node:` modules.

import type { Loader, PluginBuild } from 'esbuild'
import { afterPrologue } from './source-pass.ts'
import type { SourceStep } from './source-pass.ts'

const NAMES = ['CompressionStream', 'DecompressionStream'] as const
type Name = typeof NAMES[number]
const FROM = 'orivon-node-shim/global-compression'
const probeOf = (name: Name): string => `__orivon_shim_free_${name}`
const PROBES: Record<string, string> = Object.fromEntries(NAMES.map((name) => [name, probeOf(name)]))

const mentioned = (source: string): Name[] => /\bbrotli\b/.test(source) ? NAMES.filter((name) => new RegExp(`\\b${name}\\b`).test(source)) : []

/** The names of `candidates` that `source` reads without declaring, and whether it is an ES module; undefined where esbuild cannot read it. */
async function read (build: PluginBuild, source: string, loader: Loader, candidates: readonly Name[]): Promise<{ free: Name[], module: boolean } | undefined> {
  try {
    const { code } = await build.esbuild.transform(source, { loader, define: PROBES, logLevel: 'silent' })
    const built = await build.esbuild.build({ stdin: { contents: source, loader, sourcefile: 'file' }, metafile: true, write: false, bundle: false, logLevel: 'silent' })
    return { free: candidates.filter((name) => code.includes(probeOf(name))), module: Object.values(built.metafile.inputs)[0]?.format === 'esm' }
  } catch {
    return undefined
  }
}

export function globalBindingsStep (build: PluginBuild, skip: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => mentioned(source).length > 0 && !skip(file),
    apply: async (source, _file, loader) => {
      const found = await read(build, source, loader, mentioned(source))
      if (found === undefined || found.free.length === 0) return undefined
      const names = found.free.join(', ')
      const added = found.module ? `import { ${names} } from ${JSON.stringify(FROM)};` : `var { ${names} } = require(${JSON.stringify(FROM)});`
      return afterPrologue(source, added)
    }
  }
}
