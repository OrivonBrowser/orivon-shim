// Where a `require` request is looked for, behind Node's function names: `Module._resolveFilename`, `_findPath`,
// `_resolveLookupPaths`, `_nodeModulePaths`, `_initPaths`. A relative or absolute path, or the name of a builtin, is
// answered; a bare package name is not: nothing here searches `node_modules`, since a bundle resolves its packages
// when it is built. A path is tried as written, then with `.js`, `.cjs`, `.json`, then as a folder holding `index.js`.
//
// The only file operation a page has is `readFileSync`, so a file is probed by reading it; the text read is held for
// the load that follows (`readSource`), which is how a file a `require` finds is read once.

import { dirname, isAbsolute, resolve } from 'path/posix'
import { invalidArgType } from '../arg-errors.js'
import { invalidValue } from '../fs/arguments.js'
import { readFileSync } from '../fs/fs.js'
import { hasBuiltin } from './cjs-builtins.js'
import { debug, Module, type ResolveOptions } from './module-class.js'

const SUFFIXES = ['', '.js', '.cjs', '.json', '/index.js'] as const
const MISSING = new Set(['ENOENT', 'EISDIR', 'ENOTDIR'])

/** The file's text, or undefined when nothing readable is there. A denial or any other failure is not "missing". */
export function tryRead (path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8') as string
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code !== undefined && MISSING.has(code)) return undefined
    throw error
  }
}

/** The latest file a probe found with its text, so the load that follows does not read it twice. */
let probed: { filename: string, source: string } | undefined

/** The text of `filename`: what the probe that found it read, once, else a read of the file. */
export function readSource (filename: string): string {
  const held = probed
  probed = undefined
  if (held !== undefined && held.filename === filename) return held.source
  return readFileSync(filename, 'utf8') as string
}

/** The file a path resolved to, for a module that loaded: its cache entry is what says the answer is still valid. */
const resolutions = new Map<string, string>()

function isRelative (request: string): boolean {
  return request.charCodeAt(0) === 0x2E && (request.length === 1 || request === '..' || request.startsWith('./') || request.startsWith('../'))
}

function isPath (request: string): boolean {
  return isRelative(request) || request.startsWith('/')
}

function notFound (request: string, parent: Module | null | undefined, why = ''): Error {
  const requireStack: string[] = []
  for (let cursor = parent; cursor !== null && cursor !== undefined; cursor = cursor.parent) requireStack.push(cursor.filename ?? cursor.id)
  const stack = requireStack.length > 0 ? `\nRequire stack:\n- ${requireStack.join('\n- ')}` : ''
  return Object.assign(new Error(`Cannot find module '${request}'${stack}${why}`), { code: 'MODULE_NOT_FOUND', requireStack })
}

function bareRefusal (request: string, parent: Module | null | undefined): Error {
  return notFound(request, parent,
    "\nThe shim's require loads a relative or absolute path, or a shim builtin by name, and does not search node_modules: bundle the package into the app instead.")
}

export function _findPath (request: string, paths: readonly string[] | null | undefined, isMain?: boolean): string | false {
  void isMain
  const absoluteRequest = isAbsolute(request)
  if (absoluteRequest) paths = ['']
  else if (paths === null || paths === undefined || paths.length === 0) return false
  for (const curPath of paths) {
    if (typeof curPath !== 'string') throw invalidArgType('paths', 'array of strings', paths)
    // A native addon is a WebAssembly build fetched by its address (addon/), so its `.node` path is never read.
    if (request.endsWith('.node')) return resolve(curPath, request)
    const bare = resolve(curPath, request).replace(/\/+$/, '')
    const remembered = resolutions.get(bare)
    if (remembered !== undefined && Module._cache[remembered] !== undefined) return remembered
    for (const suffix of SUFFIXES) {
      const filename = `${bare}${suffix}`
      if (Module._cache[filename] !== undefined) return filename
      const source = tryRead(filename)
      if (source !== undefined) {
        resolutions.set(bare, filename)
        probed = { filename, source }
        return filename
      }
    }
  }
  return false
}

export function _nodeModulePaths (from: string): string[] {
  // Guarantee that 'from' is absolute.
  from = resolve(from)
  if (from === '/') return ['/node_modules']
  const paths: string[] = []
  const nodeModules = 'node_modules'
  for (let i = from.length - 1, matched = 0, last = from.length; i >= 0; --i) {
    const code = from.charCodeAt(i)
    if (code === 0x2F) {
      if (matched !== nodeModules.length) paths.push(`${from.slice(0, last)}/node_modules`)
      last = i
      matched = 0
    } else if (matched !== -1) {
      if (nodeModules.charCodeAt(nodeModules.length - 1 - matched) === code) ++matched
      else matched = -1
    }
  }
  paths.push('/node_modules')
  return paths
}

export function _resolveLookupPaths (request: string, parent?: Module | null): string[] | null {
  if (hasBuiltin(request)) {
    debug('looking for %j in []', request)
    return null
  }
  // Check for node modules paths.
  if (request.charAt(0) !== '.' || (request.length > 1 && request.charAt(1) !== '.' && request.charAt(1) !== '/')) {
    const paths = parent?.paths !== undefined && parent.paths.length > 0 ? [...parent.paths] : []
    debug('looking for %j in %j', request, paths)
    return paths.length > 0 ? paths : null
  }
  if (!parent || !parent.id || !parent.filename) {
    // `require('./path/to/foo')` of a module with no file: relative to the working directory.
    const mainPaths = ['.']
    debug('looking for %j in %j', request, mainPaths)
    return mainPaths
  }
  debug('RELATIVE: requested: %s from parent.id %s', request, parent.id)
  const parentDir = [dirname(parent.filename)]
  debug('looking for %j', parentDir)
  return parentDir
}

/** The places Node adds after a module's own `node_modules` folders are the app's to configure, and there are none here. */
export function _initPaths (): void {}

export function _resolveFilename (request: string, parent?: Module | null, isMain?: boolean, options?: ResolveOptions): string {
  if (hasBuiltin(request)) return request
  let paths: string[] | null
  if (typeof options === 'object' && options !== null) {
    if (Array.isArray(options.paths)) {
      if (isRelative(request)) {
        paths = options.paths
      } else {
        const fakeParent = new Module('', null)
        paths = []
        for (const path of options.paths) {
          fakeParent.paths = Module._nodeModulePaths(path)
          for (const lookupPath of Module._resolveLookupPaths(request, fakeParent) ?? []) {
            if (!paths.includes(lookupPath)) paths.push(lookupPath)
          }
        }
      }
    } else if (options.paths === undefined) {
      paths = Module._resolveLookupPaths(request, parent)
    } else {
      throw invalidValue('options.paths', options.paths)
    }
  } else {
    paths = Module._resolveLookupPaths(request, parent)
  }
  // A package is looked for in `node_modules` folders; none is searched, so a bare name is not found (a `.node` path
  // is the one exception: it is an address, resolved as it is).
  if (!isPath(request) && !request.endsWith('.node')) throw bareRefusal(request, parent)
  const filename = request.endsWith('.node') && !isPath(request) ? request : Module._findPath(request, paths, isMain)
  if (filename !== false) return filename
  throw notFound(request, parent)
}
