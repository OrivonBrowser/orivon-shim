// What a run-time `require` does with a file's text, and the `require` function a module is handed. The class and the
// loading order live in module-class.ts and module-load.ts; this file is the part that evaluates. A file is
// evaluated by vm.runInThisContext, as a function expression Node's own wrapper writes, which needs the served CSP's
// 'unsafe-eval' (the same CSP a page and a child host carry); where a CSP refuses it the call fails with a named error,
// never silently. A shebang and a byte-order mark are stripped, since the engine reads neither at the head of a function
// body, and a JSON file that does not parse names its file.

import { refuseShim } from '../errors.js'
import { invalidArgType } from '../arg-errors.js'
import type { Module, ModuleConstructor, ResolveOptions } from './module-class.js'
import { pathToFileURL } from './url.js'
import { runInThisContext } from './vm.js'

export interface CjsRequire {
  (id: string): unknown
  resolve: ((request: string, options?: ResolveOptions) => string) & { paths: (request: string) => string[] | null }
  main: Module | undefined
  extensions: ModuleConstructor['_extensions']
  cache: ModuleConstructor['_cache']
}

/** The members of the page's `process` the loader reads and sets. */
export interface LoaderProcess {
  mainModule?: Module
  emitWarning?: (warning: string) => void
  argv?: string[]
  cwd?: () => string
}

/** The page's `process`, which is absent where the shim's globals are not installed. */
export function processOf (): LoaderProcess | undefined {
  return (globalThis as unknown as { process?: LoaderProcess }).process
}

/** The text without a leading byte-order mark (the file's bytes decoded as UTF-8 keep it as U+FEFF). */
export function stripBOM (content: string): string {
  return content.charCodeAt(0) === 0xFEFF ? content.slice(1) : content
}

/** Node's `Module.wrapper`: the text a file's own text goes between. The head ends on the file's first line, so no line comes before it. */
export const WRAPPER: readonly [head: string, tail: string] = ['(function (exports, require, module, __filename, __dirname) { ', '\n});']

/**
 * What an engine names a file by in a stack frame: its file URL. The `sourceURL` comment that carries it ends at white space and
 * is dropped at a quote, so a space, a `#`, a `%` and a character outside ASCII are escaped as a URL escapes them, and `'` too.
 */
export function sourceUrlOf (filename: string): string {
  return pathToFileURL(String(filename)).href.replace(/'/g, '%27')
}

/**
 * The function a file's text is: its body with `(exports, require, module, __filename, __dirname)` as parameters. The text is
 * evaluated as a function expression with its head on the file's first line, so a line of the file is the line a stack frame
 * names (a compiled function body would put it two lines lower); only a column on the first line counts the head's characters.
 * `wrapped` is the whole text of a `Module.wrap` an app replaced (a function expression to run), which is used as it is.
 */
export function compileWrapper (filename: string, content: string, wrapped?: string, extra: readonly string[] = []): (...args: unknown[]) => unknown {
  const sourceUrl = `\n//# sourceURL=${sourceUrlOf(filename)}`
  // The names `extra` adds go into the head, on the file's first line, so no line of the file moves.
  const head = extra.length === 0 ? WRAPPER[0] : WRAPPER[0].replace('__dirname)', `__dirname, ${extra.join(', ')})`)
  const text = wrapped ?? `${head}${stripBOM(content).replace(/^#!/, '//')}${WRAPPER[1]}`
  try {
    return runInThisContext(`${text}${sourceUrl}`) as (...args: unknown[]) => unknown
  } catch (error) {
    if (error instanceof EvalError) {
      throw refuseShim('module.require', 'not-applicable',
        `require('${filename}') evaluates the file, which the served Content-Security-Policy refuses without 'unsafe-eval' (${error.message})`)
    }
    throw error
  }
}

/** The value of a JSON module; a file that does not parse is named in its error's message. */
export function parseJson (filename: string, content: string): unknown {
  try {
    return JSON.parse(stripBOM(content))
  } catch (error) {
    throw Object.assign(error as Error, { message: `${filename}: ${(error as Error).message}` })
  }
}

/** Node's `validateString` for the argument of `require.resolve` and `require.resolve.paths`. */
function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value)
}

/**
 * The `require` of `mod`: a call goes through `mod.require`, so through `Module._load`; `resolve` and `resolve.paths` through
 * `Module._resolveFilename` and `Module._resolveLookupPaths`; `extensions` and `cache` are `Module`'s own objects, so a
 * handler added or an entry deleted there is seen at once. `main` is `process.mainModule` as it stands when the function is made.
 */
export function makeRequire (mod: Module, ModuleClass: ModuleConstructor): CjsRequire {
  if (!(mod instanceof ModuleClass)) throw invalidArgType('mod', 'an instance of Module', mod)
  function require (path: string): unknown {
    return mod.require(path)
  }
  function resolve (request: string, options?: ResolveOptions): string {
    validateString(request, 'request')
    return ModuleClass._resolveFilename(request, mod, false, options)
  }
  function paths (request: string): string[] | null {
    validateString(request, 'request')
    return ModuleClass._resolveLookupPaths(request, mod)
  }
  resolve.paths = paths
  require.resolve = resolve
  require.main = processOf()?.mainModule
  require.extensions = ModuleClass._extensions
  require.cache = ModuleClass._cache
  return require
}
