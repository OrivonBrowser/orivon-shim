// A preload script no build bundled: a file of the app's own files, written at run time or packed as it is, which
// `session.registerPreloadScript`, `setPreloads`, `webPreferences.preload` or a `<webview preload>` names. As Electron
// does, a page reads the file each time it is loaded, and runs it as CommonJS where the listed preloads run. A file
// that is missing or throws is reported to the page's console in Electron's words, and the page goes on.
//
// The text is evaluated by the page's own `eval`, so a page whose Content-Security-Policy leaves `'unsafe-eval'` out
// runs none of it, which the console says.

import type { BundleRef } from './boot-contract.js'
import { RUNTIME_GLOBAL, type RealmGlobal } from './seams.js'

export interface PreloadFile extends BundleRef {
  readonly file: string
  /** The file's text now, or `undefined` where no file of the app's is there. */
  readonly read: () => string | undefined
  /** Why no bundle of the build stands for the file, for the report of one that is missing. */
  readonly unlisted: string
}

export function preloadFile (file: string, read: () => string | undefined, unlisted: string): PreloadFile {
  return { url: '', format: 'iife', file, read, unlisted }
}

export const isPreloadFile = (bundle: BundleRef): bundle is PreloadFile => 'file' in bundle

/** What Electron's `require` answers a preload in a sandbox, besides `electron`. */
const SANDBOXED = new Set(['events', 'timers', 'url'])

const notFound = (name: string): Error => Object.assign(new Error(`Cannot find module '${name}'`), { code: 'MODULE_NOT_FOUND' })

function requireFor (global: RealmGlobal, file: string, nodeModules: boolean): (name: string) => unknown {
  const answer = (name: string): unknown => {
    const runtime = global[RUNTIME_GLOBAL]?.runtime
    if (!runtime) throw notFound(name)
    if (name === 'electron' || name.startsWith('electron/')) return runtime.require(name)
    // Another file of the app's, by the run-time loader of `module`.
    if (/^(\.{1,2}(\/|$)|\/)/.test(name)) return (runtime.require('module') as { createRequire: (from: string) => (request: string) => unknown }).createRequire(file)(name)
    const bare = name.replace(/^node:/, '')
    if (!nodeModules && !SANDBOXED.has(bare)) throw notFound(name)
    try { return runtime.require(bare) } catch { throw notFound(name) }
  }
  return (name) => answer(String(name))
}

/**
 * The names the text has for Node's globals where main wrote it out of a function of its own by `toString()`: the build
 * that bundled main calls the `process` and `Buffer` it gave that code `process2`, `Buffer2` and so on.
 */
const bundledNames = (text: string): string[] => [...new Set(text.match(/\b(?:process|Buffer)\d+\b/g) ?? [])]

/**
 * Gives the page `code` is about to be evaluated in the names it has for Node's globals (`bundledNames`), as main's
 * function written into `executeJavaScript` names them. A name the page has, or a global it lacks, is left alone, and a
 * declaration of the code's own stands over what is set.
 */
export function bindBundledNames (page: object, code: string): void {
  const globals = page as Record<string, unknown>
  for (const name of bundledNames(code)) {
    const own = globals[name.startsWith('Buffer') ? 'Buffer' : 'process']
    if (own !== undefined && !(name in globals)) globals[name] = own
  }
}

/** Runs `preload` in `global`'s realm. `nodeModules`: the page's preloads are not sandboxed, so `require` answers Node's modules. */
export function runPreloadFile (global: RealmGlobal, preload: PreloadFile, nodeModules: boolean): void {
  const { file } = preload
  const report = (error: unknown): void => {
    const to = (global as { console?: Console }).console ?? console
    to.error(`Unable to load preload script: ${file}`)
    to.error(error)
  }
  try {
    const text = preload.read()
    if (text === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'. ${preload.unlisted}`), { code: 'ENOENT' })
    const names = bundledNames(text)
    // The head ends on the file's first line, so a line of the file is the line a stack frame names. The outer function
    // holds the bundled names, where a declaration of the file's own stands over them.
    const source = `(function (${names.join(', ')}) { return function (exports, require, module, __filename, __dirname, process) { ${text.replace(/^\uFEFF/, '').replace(/^#!/, '//')}\n} })\n//# sourceURL=file://${encodeURI(file).replace(/'/g, '%27')}`
    const evaluate = (global as unknown as { eval: (code: string) => (...args: unknown[]) => (...args: unknown[]) => unknown }).eval
    let outer: ReturnType<typeof evaluate>
    try {
      outer = evaluate(source)
    } catch (error) {
      if ((error as Error | null)?.name !== 'EvalError') throw error
      throw new EvalError(`The page's Content-Security-Policy refuses to evaluate the script: it has no 'unsafe-eval' in script-src (${(error as Error).message})`)
    }
    const module = { exports: {} as unknown }
    const process = global.process ?? global[RUNTIME_GLOBAL]?.runtime?.require('process')
    const run = outer(...names.map((name) => name.startsWith('Buffer') ? global.Buffer : process))
    run.call(module.exports, module.exports, requireFor(global, file, nodeModules), module, file, file.slice(0, file.lastIndexOf('/')) || '/', process)
  } catch (error) {
    report(error)
  }
}
