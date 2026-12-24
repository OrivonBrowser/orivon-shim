// What esbuild is asked about. Every `onResolve` and `onLoad` whose filter matches is a round trip between esbuild and
// the plugin's process, so a filter names what its hook can answer and no more; where the path alone cannot say (the
// importer or the kind decides), the source pass marks the specifier and the hook matches the mark. Like the plugin,
// this file is erasable TypeScript that imports only `node:` modules.

import type { OnResolveArgs, OnResolveResult, PluginBuild } from 'esbuild'
import { maskSource } from './source-mask.ts'

export const escapeFilter = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

/** A filter that matches exactly these strings. */
export const exactly = (names: Iterable<string>): RegExp => new RegExp(`^(?:${[...names].map(escapeFilter).join('|')})$`)

/** A question about a request that names no file by a relative path; undefined passes it to the next one. */
export type BareHook = (args: OnResolveArgs) => Promise<OnResolveResult | undefined> | OnResolveResult | undefined

/** Registers one `onResolve` for `hooks`, asked in order, so a package name costs one round trip and not one for each. */
export function registerBareHooks (build: PluginBuild, hooks: readonly BareHook[]): void {
  build.onResolve({ filter: /^[^.]/ }, async (args) => {
    for (const hook of hooks) {
      const answer = await hook(args)
      if (answer !== undefined) return answer
    }
    return undefined
  })
}

export interface Specifier {
  /** What is written between the quotes. */
  readonly text: string
  /** The index of the closing quote, where a mark goes. */
  readonly end: number
  readonly kind: 'require-call' | 'import-statement' | 'dynamic-import'
}

const WRITTEN = /(?<![\w$.])(?:(require)\s*\(\s*|(import)\s*\(\s*|(?:import|from)\s*)(['"])/g

/** The specifiers `source` writes as one literal string, in a `require()`, an `import` or an `export ... from`. */
export function literalSpecifiers (source: string): Specifier[] {
  const found: Specifier[] = []
  for (const match of maskSource(source).matchAll(WRITTEN)) {
    const start = match.index + match[0].length
    const end = source.indexOf(match[3] as string, start)
    if (end === -1) continue
    const text = source.slice(start, end)
    if (text.includes('\n') || text.includes('\\')) continue
    found.push({ text, end, kind: match[1] !== undefined ? 'require-call' : match[2] !== undefined ? 'dynamic-import' : 'import-statement' })
  }
  return found
}

/** `source` with `mark` written at the end of each of `specifiers`; no line moves. */
export function marked (source: string, specifiers: readonly Specifier[], mark: string): string {
  let text = source
  for (const { end } of [...specifiers].sort((a, b) => b.end - a.end)) text = `${text.slice(0, end)}${mark}${text.slice(end)}`
  return text
}
