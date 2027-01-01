// Main's free name `console` is an import esbuild injects (`plugin-options.ts`), which no file may assign, though in
// Node any file may: `console = {}` where it finds none, as Emscripten's output does. Only the assignment is rewritten,
// to a property whose setter writes the injected module's own binding, which every file of main reads. Everything else
// says `console` as it was written, so the text of a function still runs where it is sent (`executeJavaScript`, a Blob
// Worker). esbuild itself says which assignments are to the free name: a file that declares its own keeps it.

import type { PluginBuild } from 'esbuild'
import type { SourceStep } from './source-pass.ts'

export const CONSOLE_SETTER = '__orivonConsole'

const MAY_ASSIGN = /(?<![.\w$])console\s*(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=(?![=>])/
const REFUSED = 'Cannot assign to "console" because it\'s an import'

/** The byte columns, by line, at which `source` assigns the name `console` that it does not declare. */
async function assignments (build: PluginBuild, source: string, loader: 'js' | 'jsx' | 'ts' | 'tsx'): Promise<Array<{ line: number, column: number }>> {
  const probe = 'orivon-console-probe'
  try {
    await build.esbuild.build({
      stdin: { contents: source, loader, sourcefile: 'file' }, bundle: true, write: false, logLevel: 'silent', logLimit: 0, inject: [probe],
      plugins: [{
        name: probe,
        setup: (one) => {
          one.onResolve({ filter: /.*/ }, (args) => args.path === probe ? { path: probe, namespace: probe } : { external: true })
          one.onLoad({ filter: /.*/, namespace: probe }, () => ({ contents: 'export const console = 0\n' }))
        }
      }]
    })
    return []
  } catch (error) {
    const { errors = [] } = error as { errors?: Array<{ text: string, location: { line: number, column: number } | null }> }
    return errors.flatMap(({ text, location }) => text.startsWith(REFUSED) && location !== null ? [location] : [])
  }
}

export function mainConsoleStep (build: PluginBuild, skip: (file: string) => boolean): SourceStep {
  return {
    wants: (source, file) => MAY_ASSIGN.test(source) && !skip(file),
    apply: async (source, _file, loader) => {
      const found = await assignments(build, source, loader as 'js' | 'jsx' | 'ts' | 'tsx')
      if (found.length === 0) return undefined
      const lines = source.split('\n').map((line) => Buffer.from(line))
      // From the end, so that what is put in moves no column still to be read.
      for (const { line, column } of found.sort((a, b) => b.line - a.line || b.column - a.column)) {
        const text = lines[line - 1] as Buffer
        lines[line - 1] = Buffer.concat([text.subarray(0, column), Buffer.from(`${CONSOLE_SETTER}.`), text.subarray(column)])
      }
      return lines.map(String).join('\n')
    }
  }
}
