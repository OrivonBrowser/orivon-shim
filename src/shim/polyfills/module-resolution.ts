// Node 24.11.1's CommonJS resolution (lib/internal/modules/cjs/loader.js): `Module._nodeModulePaths`,
// `_resolveLookupPaths`, `_findPath`, `_resolveFilename` and `_initPaths`, with the helpers they call. Every function reads
// through the file helper and the `Module` statics it is given, and calls its siblings through those statics as Node does,
// so a function a library patches onto `Module` is the one every later lookup goes through. Node's primordials are
// written as the methods they call, and its internal errors as this package's coded errors.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { delimiter, dirname, isAbsolute, normalize, relative, resolve } from 'path/posix'
import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import {
  defaultResolve, encodedSepRegEx, isRelativeSpecifier, packageExportsResolve, packageImportsResolve, type EsmContext
} from './module-esm-resolve.js'
import {
  fileUrlOf, findPackageJSON, getNearestParentPackageJSON, type PackageConfig, type ResolveFs
} from './module-package-json.js'
import { fileURLToPath } from './url.js'
import { inspect } from './util.js'

/** The conditions Node 24.11.1 gives `require`, in its order. */
export const CJS_CONDITIONS_ARRAY: readonly string[] = Object.freeze(['require', 'node', 'node-addons', 'module-sync'])
const CJS_CONDITIONS: ReadonlySet<string> = new Set(CJS_CONDITIONS_ARRAY)

/** The fields of a module this resolution reads. */
export interface ModuleLike {
  id: string
  filename?: string | null
  paths: string[]
  parent?: ModuleLike | null | undefined
}

export interface ResolveOptions {
  readonly paths?: unknown
  readonly conditions?: ReadonlySet<string>
}

/** The statics of `Module` that resolution reads and calls: through them, so a patched one is the one that runs. */
export interface ModuleStatics {
  _pathCache: Record<string, string>
  _extensions: Record<string, unknown>
  globalPaths: string[]
  _stat: (filename: string) => number
  _readPackage: (requestPath: string) => PackageConfig
  _nodeModulePaths: (from: string) => string[]
  _resolveLookupPaths: (request: string, parent?: ModuleLike | null) => string[] | null
  _findPath: (request: string, paths: readonly string[] | null | undefined, isMain: boolean, conditions?: ReadonlySet<string>) => string | false
  _resolveFilename: (request: string, parent?: ModuleLike | null, isMain?: boolean, options?: unknown) => string
}

export interface ResolutionEnv {
  readonly fs: ResolveFs
  readonly module: ModuleStatics
  readonly createModule: (id: string, parent: ModuleLike | null) => ModuleLike
  /** Node's `BuiltinModule.normalizeRequirableId`: whether `require(request)` names a builtin, with or without `node:`. */
  readonly isBuiltin: (request: string) => boolean
  /** Node's `BuiltinModule.canBeRequiredWithoutScheme`. */
  readonly canBeRequiredWithoutScheme: (id: string) => boolean
  /**
   * Whether `request` names a native addon, which is answered as written, with no file looked for: an addon is a WebAssembly
   * build fetched by its address, never a file of the app's fs. Node has no such rule, so a comparison with Node leaves it out.
   */
  readonly answeredAsWritten?: (request: string) => boolean
}

/** The folders searched after a module's own `node_modules` folders: what `_initPaths` last made. */
let modulePaths: string[] = []

const CHAR_DOT = 46

function proc (): { cwd: () => string, env: Record<string, string | undefined>, emitWarning: (message: string, type?: string, code?: string) => void } {
  return (globalThis as unknown as { process: ReturnType<typeof proc> }).process
}

/** Node's `isRelative`: `.`, `..` and paths that start `./` or `../`. */
function isRelative (path: string): boolean {
  if (path.charCodeAt(0) !== CHAR_DOT) return false
  return path.length === 1 || path === '..' || path.startsWith('./') || path.startsWith('../') || path.startsWith('..\\')
}

/** `node_modules` character codes reversed */
const nmChars = [115, 101, 108, 117, 100, 111, 109, 95, 101, 100, 111, 110]
const nmLen = nmChars.length

/** Node's POSIX `Module._nodeModulePaths(from)`: a `node_modules` folder in `from` and in each folder above it, but none inside a `node_modules` folder's own name. */
export function nodeModulePaths (from: string): string[] {
  from = resolve(from)
  if (from === '/') return ['/node_modules']
  const paths: string[] = []
  for (let i = from.length - 1, p = 0, last = from.length; i >= 0; --i) {
    const code = from.charCodeAt(i)
    if (code === 47) {
      if (p !== nmLen) paths.push(`${from.slice(0, last)}/node_modules`)
      last = i
      p = 0
    } else if (p !== -1) {
      if (nmChars[p] === code) ++p
      else p = -1
    }
  }
  paths.push('/node_modules')
  return paths
}

/** Node's `Module._initPaths()`: the folders searched last, from `NODE_PATH` and the folder `$HOME` names, which here is the app's own folder. Nothing outside it is added: there is no install prefix. */
export function initPaths (env: ResolutionEnv): void {
  const nodePath = proc().env.NODE_PATH
  const paths = [resolve(VIRTUAL_ROOT, '.node_modules'), resolve(VIRTUAL_ROOT, '.node_libraries')]
  if (nodePath !== undefined && nodePath !== '') paths.unshift(...nodePath.split(delimiter).filter(Boolean))
  modulePaths = paths
  env.module.globalPaths = modulePaths.slice()
}

/** Node's `Module._resolveLookupPaths(request, parent)`. */
export function resolveLookupPaths (env: ResolutionEnv, request: string, parent?: ModuleLike | null): string[] | null {
  if (env.isBuiltin(request)) return null
  if (request.charAt(0) !== '.' || (request.length > 1 && request.charAt(1) !== '.' && request.charAt(1) !== '/')) {
    let paths: string[]
    if ((parent?.paths?.length ?? 0) > 0) paths = [...(parent as ModuleLike).paths, ...modulePaths]
    else paths = modulePaths
    return paths.length > 0 ? paths : null
  }
  if (parent === null || parent === undefined || !parent.id || !parent.filename) return ['.']
  return [dirname(parent.filename)]
}

function toRealPath (env: ResolutionEnv, requestPath: string): string {
  return env.fs.realpath(requestPath)
}

function tryFile (env: ResolutionEnv, requestPath: string, _isMain?: boolean): string | undefined {
  const rc = env.module._stat(requestPath)
  if (rc !== 0) return undefined
  return toRealPath(env, requestPath)
}

function tryExtensions (env: ResolutionEnv, basePath: string, exts: readonly string[], isMain: boolean): string | false {
  for (const ext of exts) {
    const filename = tryFile(env, basePath + ext, isMain)
    if (filename !== undefined && filename !== '') return filename
  }
  return false
}

function tryPackage (env: ResolutionEnv, requestPath: string, exts: readonly string[], isMain: boolean, originalPath: string): string | false {
  const { main: pkg, pjsonPath } = env.module._readPackage(requestPath)
  if (pkg === undefined || pkg === '') return tryExtensions(env, resolve(requestPath, 'index'), exts, isMain)
  const filename = resolve(requestPath, pkg)
  let actual = tryFile(env, filename, isMain) || tryExtensions(env, filename, exts, isMain) || tryExtensions(env, resolve(filename, 'index'), exts, isMain)
  if (actual === false) {
    actual = tryExtensions(env, resolve(requestPath, 'index'), exts, isMain)
    if (actual === false) {
      throw Object.assign(new Error(`Cannot find module '${filename}'. Please verify that the package.json has a valid "main" entry`), {
        code: 'MODULE_NOT_FOUND', path: pjsonPath, requestPath: originalPath
      })
    }
    proc().emitWarning(`Invalid 'main' field in '${pjsonPath}' of '${pkg}'. Please either fix that or report it to the module author`, 'DeprecationWarning', 'DEP0128')
  }
  return actual
}

function esmContext (env: ResolutionEnv): EsmContext {
  return { fs: env.fs, canBeRequiredWithoutScheme: env.canBeRequiredWithoutScheme, resolveAsCommonJS: (specifier, parentUrl) => resolveAsCommonJS(env, specifier, parentUrl) }
}

function createEsmNotFoundErr (request: string, path?: string): Error & { code: string, path?: string } {
  const error = codedError(Error, 'MODULE_NOT_FOUND', `Cannot find module '${request}'`) as Error & { code: string, path?: string }
  if (path !== undefined && path !== '') error.path = path
  return error
}

function finalizeEsmResolution (env: ResolutionEnv, resolved: URL, parentPath: string | null, pkgPath: string): string {
  if (encodedSepRegEx.exec(resolved.href) !== null) {
    throw codedError(TypeError, 'ERR_INVALID_MODULE_SPECIFIER', `Invalid module "${resolved.href}" must not include encoded "/" or "\\" characters${parentPath !== null ? ` imported from ${parentPath}` : ''}`)
  }
  const filename = fileURLToPath(resolved)
  const actual = tryFile(env, filename)
  if (actual !== undefined && actual !== '') return actual
  throw createEsmNotFoundErr(filename, pkgPath)
}

const EXPORTS_PATTERN = /^((?:@[^/\\%]+\/)?[^./\\%][^/\\%]*)(\/.*)?$/

function resolveExports (env: ResolutionEnv, nmPath: string, request: string, conditions: ReadonlySet<string>): string | undefined {
  const match = EXPORTS_PATTERN.exec(request)
  const name = match?.[1]
  const expansion = match?.[2] ?? ''
  if (name === undefined || name === '') return undefined
  const pkgPath = resolve(nmPath, name)
  const pkg = env.module._readPackage(pkgPath)
  if (pkg.exists && pkg.exports != null) {
    try {
      return finalizeEsmResolution(env, packageExportsResolve(esmContext(env), fileUrlOf(`${pkgPath}/package.json`), `.${expansion}`, pkg, null, conditions), null, pkgPath)
    } catch (error) {
      if ((error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND') throw createEsmNotFoundErr(request, `${pkgPath}/package.json`)
      throw error
    }
  }
  return undefined
}

function trySelfParentPath (parent: ModuleLike | null | undefined): string | false | undefined {
  if (parent === null || parent === undefined) return false
  if (parent.filename) return parent.filename
  if (parent.id === '<repl>' || parent.id === 'internal/preload') {
    try {
      return `${proc().cwd()}/`
    } catch {
      return false
    }
  }
  return undefined
}

function trySelf (env: ResolutionEnv, parentPath: string | false | undefined, request: string, conditions: ReadonlySet<string>): string | false {
  if (!parentPath) return false
  const pkg = getNearestParentPackageJSON(env.fs, parentPath)
  if (pkg === undefined || pkg.data.exports === undefined || pkg.data.name === undefined) return false
  let expansion: string
  if (request === pkg.data.name) expansion = '.'
  else if (request.startsWith(`${pkg.data.name}/`)) expansion = `.${request.slice(pkg.data.name.length)}`
  else return false
  try {
    return finalizeEsmResolution(env, packageExportsResolve(esmContext(env), fileUrlOf(pkg.path), expansion, pkg.data, fileUrlOf(parentPath), conditions), parentPath, pkg.path)
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND') throw createEsmNotFoundErr(request, pkg.path)
    throw error
  }
}

/** Node's `Module._findPath(request, paths, isMain, conditions)`: the file a request names in the first of `paths` that has it, or `false`; the answer is kept in `Module._pathCache`. */
export function findPath (env: ResolutionEnv, request: string, paths: readonly string[] | null | undefined, isMain: boolean, conditions: ReadonlySet<string> = CJS_CONDITIONS): string | false {
  const M = env.module
  const absoluteRequest = isAbsolute(request)
  if (absoluteRequest) paths = ['']
  else if (paths === null || paths === undefined || paths.length === 0) return false
  if (env.answeredAsWritten?.(request) === true) {
    for (const curPath of paths) {
      if (typeof curPath !== 'string') throw invalidArgType('paths', 'array of strings', paths)
      return resolve(curPath, request)
    }
  }
  const cacheKey = `${request}\x00${paths.join('\x00')}`
  const entry = M._pathCache[cacheKey]
  if (entry) return entry
  let exts: string[] | undefined
  const last = request.length > 0 ? request.charCodeAt(request.length - 1) : -1
  const trailingSlash = request.length > 0 && (last === 47 || (last === CHAR_DOT && (
    request.length === 1 || request.charCodeAt(request.length - 2) === 47 ||
    (request.charCodeAt(request.length - 2) === CHAR_DOT && (request.length === 2 || request.charCodeAt(request.length - 3) === 47))
  )))
  let insidePath = true
  if (isRelative(request) && normalize(request).startsWith('..')) insidePath = false
  for (const curPath of paths) {
    if (typeof curPath !== 'string') {
      throw invalidArgType('paths', 'array of strings', paths)
    }
    if (insidePath && curPath && M._stat(curPath) < 1) continue
    if (!absoluteRequest) {
      const exportsResolved = resolveExports(env, curPath, request, conditions)
      if (exportsResolved) return exportsResolved
    }
    const basePath = resolve(curPath, request)
    let filename: string | false | undefined
    const rc = M._stat(basePath)
    if (!trailingSlash) {
      if (rc === 0) filename = toRealPath(env, basePath)
      if (!filename) {
        exts ??= Object.keys(M._extensions)
        filename = tryExtensions(env, basePath, exts, isMain)
      }
    }
    if (!filename && rc === 1) {
      exts ??= Object.keys(M._extensions)
      filename = tryPackage(env, basePath, exts, isMain, request)
    }
    if (filename) {
      M._pathCache[cacheKey] = filename
      return filename
    }
  }
  return false
}

/** Node's `Module._resolveFilename(request, parent, isMain, options)`: the filename a `require` of `request` from `parent` loads, or the builtin id as written. */
export function resolveFilename (env: ResolutionEnv, request: string, parent?: ModuleLike | null, isMain?: boolean, options?: unknown): string {
  if (env.isBuiltin(request)) return request
  try {
    return searchFilename(env, request, parent, isMain, options)
  } catch (error) {
    // A bare name is looked for in the app's own folder: where there is none to look in, nothing is there. A relative or absolute request names a file, so its refusal stands.
    if (isRelative(request) || isAbsolute(request) || env.fs.noFolder?.(error) !== true) throw error
    throw notFoundError(request, parent, error)
  }
}

/** Node's `MODULE_NOT_FOUND` for `request`, with the chain of modules that asked for it; `cause` is what ended the search, when something did. */
function notFoundError (request: string, parent: ModuleLike | null | undefined, cause?: unknown): Error {
  const requireStack: string[] = []
  for (let cursor: ModuleLike | null | undefined = parent; cursor; cursor = cursor.parent) requireStack.push(cursor.filename || cursor.id)
  let message = `Cannot find module '${request}'`
  if (requireStack.length > 0) message = `${message}\nRequire stack:\n- ${requireStack.join('\n- ')}`
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code: 'MODULE_NOT_FOUND', requireStack })
}

function searchFilename (env: ResolutionEnv, request: string, parent: ModuleLike | null | undefined, isMain: boolean | undefined, options: unknown): string {
  const M = env.module
  const opts = options as ResolveOptions | undefined
  const conditions = opts?.conditions ?? CJS_CONDITIONS
  let paths: string[] | null
  if (typeof options === 'object' && options !== null) {
    const given = opts?.paths
    if (Array.isArray(given)) {
      if (isRelative(request)) {
        paths = given as string[]
      } else {
        const fakeParent = env.createModule('', null)
        paths = []
        for (const path of given as string[]) {
          fakeParent.paths = M._nodeModulePaths(path)
          const lookupPaths = M._resolveLookupPaths(request, fakeParent) as string[]
          for (const lookup of lookupPaths) if (!paths.includes(lookup)) paths.push(lookup)
        }
      }
    } else if (given === undefined) {
      paths = M._resolveLookupPaths(request, parent)
    } else {
      throw invalidOptionValue('options.paths', given)
    }
  } else {
    paths = M._resolveLookupPaths(request, parent)
  }
  // A request for an addon is answered as written before any file is read: no `package.json` is looked at for it.
  const addon = env.answeredAsWritten?.(request) === true
  if (addon && !isRelative(request) && !isAbsolute(request)) return request
  if (!addon && request[0] === '#' && (parent?.filename || parent?.id === '<repl>')) {
    const parentPath = parent?.filename ?? `${proc().cwd()}/`
    const pkg = getNearestParentPackageJSON(env.fs, parentPath)
    if (pkg?.data.imports != null) {
      try {
        return finalizeEsmResolution(env, packageImportsResolve(esmContext(env), request, fileUrlOf(parentPath), conditions), parentPath, pkg.path)
      } catch (error) {
        if ((error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND') throw createEsmNotFoundErr(request)
        throw error
      }
    }
  }
  const selfResolved = addon ? false : trySelf(env, trySelfParentPath(parent), request, conditions)
  if (selfResolved) {
    const list = paths ?? []
    M._pathCache[`${request}\x00${list.length === 1 ? list[0] as string : list.join('\x00')}`] = selfResolved
    return selfResolved
  }
  const filename = M._findPath(request, paths, isMain === true, conditions)
  if (filename) return filename
  throw notFoundError(request, parent)
}

function invalidOptionValue (name: string, value: unknown): Error {
  let inspected = inspect(value)
  if (inspected.length > 128) inspected = `${inspected.slice(0, 128)}...`
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${name.includes('.') ? 'property' : 'argument'} '${name}' is invalid. Received ${inspected}`)
}

/** Node's `resolveAsCommonJS`: what `require` would have named for an ES module specifier, as the hint of a not-found error. */
function resolveAsCommonJS (env: ResolutionEnv, specifier: string, parentURL: string): string | false {
  try {
    const parent = fileURLToPath(parentURL)
    const tmpModule = env.createModule(parent, null)
    tmpModule.paths = env.module._nodeModulePaths(parent)
    let found = env.module._resolveFilename(specifier, tmpModule, false)
    if (isRelativeSpecifier(specifier)) {
      const foundUrl = fileUrlOf(found).pathname
      found = relative(parentURL.slice('file://'.length, parentURL.lastIndexOf('/')), foundUrl)
      if (!found.startsWith('../')) found = `./${found}`
    } else if (specifier[0] !== undefined && specifier[0] !== '/' && specifier[0] !== '.') {
      const i = specifier.indexOf('/')
      const pkg = i === -1 ? specifier : specifier.slice(0, i)
      const needle = `/node_modules/${pkg}/`
      const index = found.lastIndexOf(needle)
      if (index !== -1) found = `${pkg}/${found.slice(index + needle.length).split('/').map(encodeURIComponent).join('/')}`
      else found = `${fileUrlOf(found).href}`
    }
    return found
  } catch {
    return false
  }
}

/** `module.findPackageJSON(specifier, base)` over this resolution's file helper. */
export function findPackageJson (env: ResolutionEnv, args: readonly unknown[]): string | undefined {
  const ctx = esmContext(env)
  return findPackageJSON(env.fs, (specifier, parentUrl) => {
    try {
      return defaultResolve(ctx, specifier, parentUrl)
    } catch (error) {
      if ((error as { code?: string }).code === 'ERR_UNSUPPORTED_DIR_IMPORT') return (error as { url: string }).url
      throw error
    }
  }, args)
}

/** The statics assigned in `Module._initPaths`'s place before it has run: the fixed folders only. */
export function modulePathsSnapshot (): readonly string[] {
  return modulePaths
}
