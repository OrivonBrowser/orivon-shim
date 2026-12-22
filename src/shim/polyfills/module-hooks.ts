// The seams of the CommonJS loader that the rest of the `module` surface plugs into. `Module._load` asks
// `resolveWithHooks` for the file a request names, `Module._extensions['.js']` and `['.json']` ask `loadWithHooks` for a
// file's text, and `Module.prototype._compile` calls `observeLoad` with what it is about to evaluate. Each is the
// identity while nothing is registered; the registration lives with the code that fills it, so this file never grows a
// dependency on it.

import { loadThroughHooks, resolveThroughHooks } from './module-customization.js'

/** What loading a file answers: the module format (`commonjs`, `json`, `module`) and its text or bytes. */
export type LoadResult = { format: string, source: string | Uint8Array }

/** Called with each file's name and text just before a require evaluates it. A source-map registration pushes here. */
export const loadObservers: Array<(filename: string, source: string) => void> = []

export function observeLoad (filename: string, source: string): void {
  for (const observer of [...loadObservers]) observer(filename, source)
}

/**
 * What a run-time module's own `import(...)` calls in place of the engine's: `rewrite` points each one of a CommonJS
 * text at `__ovImport` (undefined for a text with none), and `from` answers that function for a file. module-import.ts
 * fills both.
 */
export const compileImports: {
  rewrite?: (content: string) => string | undefined
  from?: (filename: string) => (specifier: unknown, options?: unknown) => Promise<unknown>
  isModule?: (content: string) => boolean
  /** `require()` of an ES module: what `module.exports` is for the text of `filename`. */
  requireEsm?: (content: string, filename: string) => unknown
  /** Loads and runs the ES module at `filename` as the program's entry, later: `runMain`'s. */
  runEsm?: (filename: string) => void
} = {}

/** The specifier resolved: `defaultResolve` while no hook is registered. `parentFilename` is the requiring file, if it has one. */
export function resolveWithHooks (specifier: string, parentFilename: string | undefined, defaultResolve: (specifier: string) => string): string {
  return resolveThroughHooks(specifier, parentFilename, defaultResolve)
}

/** The file loaded: `defaultLoad` while no hook is registered. */
export function loadWithHooks (filename: string, defaultLoad: (filename: string) => LoadResult): LoadResult {
  return loadThroughHooks(filename, defaultLoad)
}
