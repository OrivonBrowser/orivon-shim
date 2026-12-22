// Node 24.11.1's resolution of a package's `exports` and `imports` and of an ES module specifier
// (lib/internal/modules/esm/resolve.js), which the CommonJS loader's `require` also runs for a package that has an
// `exports` field, a `#specifier` or a reference to its own name. Pure functions: the file helper they read through is
// passed in, and so is the test for a builtin id. Node's primordials are written as the methods they call, and its
// internal errors as this package's coded errors.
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

import { resolve } from 'path/posix'
import { codedError } from '../node-errors.js'
import {
  canParseUrl, fileUrlOf, getPackageJSONURL, getPackageScopeConfig, moduleNotFound, parseUrl, readPackage,
  type PackageConfig, type ResolveFs
} from './module-package-json.js'
import { fileURLToPath } from './url.js'

/** What the resolver needs besides its arguments. */
export interface EsmContext {
  readonly fs: ResolveFs
  /** Node's `canBeRequiredWithoutScheme`: a builtin id that `require` takes without `node:`. */
  readonly canBeRequiredWithoutScheme: (id: string) => boolean
  /** The hint `decorateErrorWithCommonJSHints` adds to a not-found error: the CommonJS answer for the same specifier, or `false`. */
  readonly resolveAsCommonJS?: (specifier: string, parentUrl: string) => string | false
}

export type PackageTarget = string | null | readonly PackageTarget[] | { readonly [key: string]: PackageTarget }

function warn (message: string, code: string): void {
  const proc = (globalThis as { process?: { noDeprecation?: boolean, emitWarning?: (message: string, type: string, code: string) => void } }).process
  if (proc?.noDeprecation === true) return
  proc?.emitWarning?.(message, 'DeprecationWarning', code)
}

const emittedPackageWarnings = new Set<string>()

function emitTrailingSlashPatternDeprecation (match: string, pjsonUrl: URL, base: URL | string | null): void {
  const pjsonPath = fileURLToPath(pjsonUrl)
  if (emittedPackageWarnings.has(`${pjsonPath}|${match}`)) return
  emittedPackageWarnings.add(`${pjsonPath}|${match}`)
  warn(`Use of deprecated trailing slash pattern mapping "${match}" in the "exports" field module resolution of the package at ${pjsonPath}${base !== null ? ` imported from ${fileURLToPath(base)}` : ''}. Mapping specifiers ending in "/" is no longer supported.`, 'DEP0155')
}

const doubleSlashRegEx = /[/\\][/\\]/

function emitInvalidSegmentDeprecation (target: string, request: string, match: string, pjsonUrl: URL, internal: boolean, base: URL | string | null, isTarget: boolean): void {
  const pjsonPath = fileURLToPath(pjsonUrl)
  const double = doubleSlashRegEx.exec(isTarget ? target : request) !== null
  warn(`Use of deprecated ${double ? 'double slash' : 'leading or trailing slash matching'} resolving "${target}" for module request "${request}" ${request !== match ? `matched to "${match}" ` : ''}in the "${internal ? 'imports' : 'exports'}" field module resolution of the package at ${pjsonPath}${base !== null ? ` imported from ${fileURLToPath(base)}` : ''}.`, 'DEP0166')
}

const legacyMainResolveExtensions = ['', '.js', '.json', '.node', '/index.js', '/index.json', '/index.node', './index.js', './index.json', './index.node']

/** Node's `legacyMainResolve`: the file a package without `exports` answers for its bare name: `main` as written, with an extension or as a folder, then the package's own `index`. */
export function legacyMainResolve (ctx: EsmContext, packageJSONUrl: URL, packageConfig: PackageConfig, base: URL | string | undefined): URL {
  const pkgPath = fileURLToPath(new URL('.', packageJSONUrl))
  let initial = pkgPath
  let found: number | undefined
  if (packageConfig.main !== undefined) {
    initial = resolve(pkgPath, packageConfig.main)
    for (let index = 0; index <= 6 && found === undefined; index += 1) {
      if (ctx.fs.stat(`${initial}${legacyMainResolveExtensions[index] as string}`) === 0) found = index
    }
  }
  for (let index = 7; index <= 9 && found === undefined; index += 1) {
    if (ctx.fs.stat(resolve(pkgPath, legacyMainResolveExtensions[index] as string)) === 0) found = index
  }
  if (found === undefined) {
    const where = base === undefined ? '' : fileURLToPath(base)
    throw codedError(Error, 'ERR_MODULE_NOT_FOUND', `Cannot find package '${packageConfig.main !== undefined ? `${initial}.js` : resolve(pkgPath, 'index.js')}' imported from ${where}`)
  }
  const maybeMain = found <= 6 ? packageConfig.main !== undefined && packageConfig.main !== '' ? packageConfig.main : './' : ''
  return fileUrlOf(resolve(pkgPath, `${maybeMain}${legacyMainResolveExtensions[found] as string}`))
}

const encodedSepRegEx = /%2F|%5C/i
export { encodedSepRegEx }

/** Node's `finalizeResolution`: the resolved file URL if it names a file, with its links followed; the errors for a folder and for nothing. */
export function finalizeResolution (ctx: EsmContext, resolved: URL, base: string | URL): URL {
  const basePath = (): string => {
    try {
      return fileURLToPath(base)
    } catch {
      return String(base)
    }
  }
  if (encodedSepRegEx.exec(resolved.pathname) !== null) {
    throw codedError(TypeError, 'ERR_INVALID_MODULE_SPECIFIER', `Invalid module "${resolved.pathname}" must not include encoded "/" or "\\" characters imported from ${basePath()}`)
  }
  const path = fileURLToPath(resolved)
  const stats = ctx.fs.stat(path.endsWith('/') ? path.slice(0, -1) : path)
  if (stats === 1) {
    const error = codedError(Error, 'ERR_UNSUPPORTED_DIR_IMPORT', `Directory import '${path}' is not supported resolving ES modules imported from ${basePath()}`)
    ;(error as { url?: string }).url = String(resolved)
    throw error
  }
  if (stats !== 0) throw moduleNotFound(path !== '' ? path : resolved.pathname, basePath(), String(resolved))
  const real = ctx.fs.realpath(path)
  const url = fileUrlOf(real + (path.endsWith('/') ? '/' : ''))
  url.search = resolved.search
  url.hash = resolved.hash
  return url
}

function importNotDefined (specifier: string, packageJSONUrl: URL | undefined, base: URL | string): Error & { code: string } {
  const packagePath = packageJSONUrl === undefined ? undefined : fileURLToPath(new URL('.', packageJSONUrl))
  return codedError(TypeError, 'ERR_PACKAGE_IMPORT_NOT_DEFINED', `Package import specifier "${specifier}" is not defined${packagePath !== undefined && packagePath !== '' ? ` in package ${packagePath}package.json` : ''} imported from ${fileURLToPath(base)}`)
}

function exportsNotFound (subpath: string, packageJSONUrl: URL, base: URL | string | null): Error & { code: string } {
  const pkgPath = fileURLToPath(new URL('.', packageJSONUrl))
  const importedFrom = base !== null ? ` imported from ${fileURLToPath(base)}` : ''
  if (subpath === '.') return codedError(Error, 'ERR_PACKAGE_PATH_NOT_EXPORTED', `No "exports" main defined in ${pkgPath}package.json${importedFrom}`)
  return codedError(Error, 'ERR_PACKAGE_PATH_NOT_EXPORTED', `Package subpath '${subpath}' is not defined by "exports" in ${pkgPath}package.json${importedFrom}`)
}

function throwInvalidSubpath (request: string, match: string, packageJSONUrl: URL, internal: boolean, base: URL | string | null): never {
  const reason = `request is not a valid match in pattern "${match}" for the "${internal ? 'imports' : 'exports'}" resolution of ${fileURLToPath(packageJSONUrl)}`
  throw codedError(TypeError, 'ERR_INVALID_MODULE_SPECIFIER', `Invalid module "${request}" ${reason}${base !== null ? ` imported from ${fileURLToPath(base)}` : ''}`)
}

function invalidPackageTarget (subpath: string, target: unknown, packageJSONUrl: URL, internal: boolean, base: URL | string | null): Error & { code: string } {
  // A target that is an object or an array is written as JSON first and quoted again, as Node words it.
  const text = typeof target === 'object' && target !== null ? JSON.stringify(target, null, '') : `${String(target)}`
  const pkgPath = fileURLToPath(new URL('.', packageJSONUrl))
  const importedFrom = base !== null ? ` imported from ${fileURLToPath(base)}` : ''
  const relError = !internal && text.length > 0 && !text.startsWith('./')
  const hint = relError ? '; targets must start with "./"' : ''
  if (subpath === '.') {
    return codedError(Error, 'ERR_INVALID_PACKAGE_TARGET', `Invalid "exports" main target ${JSON.stringify(text)} defined in the package config ${pkgPath}package.json${importedFrom}${hint}`)
  }
  return codedError(Error, 'ERR_INVALID_PACKAGE_TARGET', `Invalid "${internal ? 'imports' : 'exports'}" target ${JSON.stringify(text)} defined for '${subpath}' in the package config ${pkgPath}package.json${importedFrom}${hint}`)
}

const invalidSegmentRegEx = /(^|\\|\/)((\.|%2e)(\.|%2e)?|(n|%6e|%4e)(o|%6f|%4f)(d|%64|%44)(e|%65|%45)(_|%5f)(m|%6d|%4d)(o|%6f|%4f)(d|%64|%44)(u|%75|%55)(l|%6c|%4c)(e|%65|%45)(s|%73|%53))?(\\|\/|$)/i
const deprecatedInvalidSegmentRegEx = /(^|\\|\/)((\.|%2e)(\.|%2e)?|(n|%6e|%4e)(o|%6f|%4f)(d|%64|%44)(e|%65|%45)(_|%5f)(m|%6d|%4d)(o|%6f|%4f)(d|%64|%44)(u|%75|%55)(l|%6c|%4c)(e|%65|%45)(s|%73|%53))(\\|\/|$)/i
const patternRegEx = /\*/g

function resolvePackageTargetString (
  ctx: EsmContext, target: string, subpath: string, match: string, packageJSONUrl: URL, base: URL | string | null,
  pattern: boolean, internal: boolean, isPathMap: boolean, conditions: ReadonlySet<string>
): URL {
  if (subpath !== '' && !pattern && target[target.length - 1] !== '/') throw invalidPackageTarget(match, target, packageJSONUrl, internal, base)
  if (!target.startsWith('./')) {
    if (internal && target[0] !== '/' && !target.startsWith('../')) {
      if (!canParseUrl(target)) {
        const exportTarget = pattern ? target.replace(patternRegEx, () => subpath) : target + subpath
        return packageResolve(ctx, exportTarget, packageJSONUrl, conditions)
      }
    }
    throw invalidPackageTarget(match, target, packageJSONUrl, internal, base)
  }
  if (invalidSegmentRegEx.exec(target.slice(2)) !== null) {
    if (deprecatedInvalidSegmentRegEx.exec(target.slice(2)) === null) {
      if (!isPathMap) {
        const request = pattern ? match.replace(patternRegEx, () => subpath) : match + subpath
        const resolvedTarget = pattern ? target.replace(patternRegEx, () => subpath) : target
        emitInvalidSegmentDeprecation(resolvedTarget, request, match, packageJSONUrl, internal, base, true)
      }
    } else {
      throw invalidPackageTarget(match, target, packageJSONUrl, internal, base)
    }
  }
  const resolved = new URL(target, packageJSONUrl)
  const resolvedPath = resolved.pathname
  const packagePath = new URL('.', packageJSONUrl).pathname
  if (!resolvedPath.startsWith(packagePath)) throw invalidPackageTarget(match, target, packageJSONUrl, internal, base)
  if (subpath === '') return resolved
  if (invalidSegmentRegEx.exec(subpath) !== null) {
    const request = pattern ? match.replace(patternRegEx, () => subpath) : match + subpath
    if (deprecatedInvalidSegmentRegEx.exec(subpath) === null) {
      if (!isPathMap) {
        const resolvedTarget = pattern ? target.replace(patternRegEx, () => subpath) : target
        emitInvalidSegmentDeprecation(resolvedTarget, request, match, packageJSONUrl, internal, base, false)
      }
    } else {
      throwInvalidSubpath(request, match, packageJSONUrl, internal, base)
    }
  }
  if (pattern) return new URL(resolved.href.replace(patternRegEx, () => subpath))
  return new URL(subpath, resolved)
}

function isArrayIndex (key: string): boolean {
  const keyNum = +key
  if (`${keyNum}` !== key) return false
  return keyNum >= 0 && keyNum < 0xFFFF_FFFF
}

/** Node's `resolvePackageTarget`: a string, an array of fallbacks or an object of conditions, down to the URL of a file; `null` for a target that is switched off and `undefined` for conditions none of which is met. */
export function resolvePackageTarget (
  ctx: EsmContext, packageJSONUrl: URL, target: unknown, subpath: string, packageSubpath: string, base: URL | string | null,
  pattern: boolean, internal: boolean, isPathMap: boolean, conditions: ReadonlySet<string>
): URL | null | undefined {
  if (typeof target === 'string') {
    return resolvePackageTargetString(ctx, target, subpath, packageSubpath, packageJSONUrl, base, pattern, internal, isPathMap, conditions)
  } else if (Array.isArray(target)) {
    if (target.length === 0) return null
    let lastException: unknown
    for (const targetItem of target as unknown[]) {
      let resolveResult: URL | null | undefined
      try {
        resolveResult = resolvePackageTarget(ctx, packageJSONUrl, targetItem, subpath, packageSubpath, base, pattern, internal, isPathMap, conditions)
      } catch (error) {
        lastException = error
        if ((error as { code?: string }).code === 'ERR_INVALID_PACKAGE_TARGET') continue
        throw error
      }
      if (resolveResult === undefined) continue
      if (resolveResult === null) {
        lastException = null
        continue
      }
      return resolveResult
    }
    if (lastException === undefined || lastException === null) return lastException
    throw lastException
  } else if (typeof target === 'object' && target !== null) {
    const keys = Object.getOwnPropertyNames(target)
    for (const key of keys) {
      if (isArrayIndex(key)) {
        throw codedError(Error, 'ERR_INVALID_PACKAGE_CONFIG', `Invalid package config ${fileURLToPath(packageJSONUrl)}${base !== null ? ` while importing ${String(base)}` : ''}. "exports" cannot contain numeric property keys.`)
      }
    }
    for (const key of keys) {
      if (key === 'default' || conditions.has(key)) {
        const conditionalTarget = (target as Record<string, unknown>)[key]
        const resolveResult = resolvePackageTarget(ctx, packageJSONUrl, conditionalTarget, subpath, packageSubpath, base, pattern, internal, isPathMap, conditions)
        if (resolveResult === undefined) continue
        return resolveResult
      }
    }
    return undefined
  } else if (target === null) {
    return null
  }
  throw invalidPackageTarget(packageSubpath, target, packageJSONUrl, internal, base)
}

function isConditionalExportsMainSugar (exports: unknown, packageJSONUrl: URL, base: URL | string | null): boolean {
  if (typeof exports === 'string' || Array.isArray(exports)) return true
  if (typeof exports !== 'object' || exports === null) return false
  const keys = Object.getOwnPropertyNames(exports)
  let isConditionalSugar = false
  let count = 0
  for (const key of keys) {
    const curIsConditionalSugar = key === '' || key[0] !== '.'
    if (count++ === 0) {
      isConditionalSugar = curIsConditionalSugar
    } else if (isConditionalSugar !== curIsConditionalSugar) {
      throw codedError(Error, 'ERR_INVALID_PACKAGE_CONFIG',
        `Invalid package config ${fileURLToPath(packageJSONUrl)}${base !== null ? ` while importing ${String(base)}` : ''}. "exports" cannot contain some keys starting with '.' and some not. The exports object must either be an object of package subpath keys or an object of main entry condition name keys only.`)
    }
  }
  return isConditionalSugar
}

function patternKeyCompare (a: string, b: string): number {
  const aPatternIndex = a.indexOf('*')
  const bPatternIndex = b.indexOf('*')
  const baseLenA = aPatternIndex === -1 ? a.length : aPatternIndex + 1
  const baseLenB = bPatternIndex === -1 ? b.length : bPatternIndex + 1
  if (baseLenA > baseLenB) return -1
  if (baseLenB > baseLenA) return 1
  if (aPatternIndex === -1) return 1
  if (bPatternIndex === -1) return -1
  if (a.length > b.length) return -1
  if (b.length > a.length) return 1
  return 0
}

const hasOwn = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key)

/** Node's `packageExportsResolve`: the file a package's `exports` gives for a subpath (`.` for the package itself) under a set of conditions. */
export function packageExportsResolve (ctx: EsmContext, packageJSONUrl: URL, packageSubpath: string, packageConfig: PackageConfig, base: URL | string | null, conditions: ReadonlySet<string>): URL {
  let exports = packageConfig.exports as Record<string, unknown>
  if (isConditionalExportsMainSugar(exports, packageJSONUrl, base)) exports = { '.': exports }
  if (hasOwn(exports, packageSubpath) && !packageSubpath.includes('*') && !packageSubpath.endsWith('/')) {
    const target = exports[packageSubpath]
    const resolveResult = resolvePackageTarget(ctx, packageJSONUrl, target, '', packageSubpath, base, false, false, false, conditions)
    if (resolveResult === null || resolveResult === undefined) throw exportsNotFound(packageSubpath, packageJSONUrl, base)
    return resolveResult
  }
  let bestMatch = ''
  let bestMatchSubpath: string | undefined
  for (const key of Object.getOwnPropertyNames(exports)) {
    const patternIndex = key.indexOf('*')
    if (patternIndex !== -1 && packageSubpath.startsWith(key.slice(0, patternIndex))) {
      if (packageSubpath.endsWith('/')) emitTrailingSlashPatternDeprecation(packageSubpath, packageJSONUrl, base)
      const patternTrailer = key.slice(patternIndex + 1)
      if (packageSubpath.length >= key.length && packageSubpath.endsWith(patternTrailer) && patternKeyCompare(bestMatch, key) === 1 && key.lastIndexOf('*') === patternIndex) {
        bestMatch = key
        bestMatchSubpath = packageSubpath.slice(patternIndex, packageSubpath.length - patternTrailer.length)
      }
    }
  }
  if (bestMatch !== '') {
    const target = exports[bestMatch]
    const resolveResult = resolvePackageTarget(ctx, packageJSONUrl, target, bestMatchSubpath as string, bestMatch, base, true, false, packageSubpath.endsWith('/'), conditions)
    if (resolveResult === null || resolveResult === undefined) throw exportsNotFound(packageSubpath, packageJSONUrl, base)
    return resolveResult
  }
  throw exportsNotFound(packageSubpath, packageJSONUrl, base)
}

/** Node's `packageImportsResolve`: the file a `#specifier` names in the `imports` of the package that holds `base`. */
export function packageImportsResolve (ctx: EsmContext, name: string, base: URL, conditions: ReadonlySet<string>): URL {
  if (name === '#' || name.startsWith('#/') || name.endsWith('/')) {
    throw codedError(TypeError, 'ERR_INVALID_MODULE_SPECIFIER', `Invalid module "${name}" is not a valid internal imports specifier name imported from ${fileURLToPath(base)}`)
  }
  let packageJSONUrl: URL | undefined
  const packageConfig = getPackageScopeConfig(ctx.fs, base)
  if (packageConfig.exists) {
    packageJSONUrl = fileUrlOf(packageConfig.pjsonPath)
    const imports = packageConfig.imports as Record<string, unknown> | undefined
    if (imports !== undefined && Boolean(imports)) {
      if (hasOwn(imports, name) && !name.includes('*')) {
        const resolveResult = resolvePackageTarget(ctx, packageJSONUrl, imports[name], '', name, base, false, true, false, conditions)
        if (resolveResult !== null && resolveResult !== undefined) return resolveResult
      } else {
        let bestMatch = ''
        let bestMatchSubpath: string | undefined
        for (const key of Object.getOwnPropertyNames(imports)) {
          const patternIndex = key.indexOf('*')
          if (patternIndex !== -1 && name.startsWith(key.slice(0, patternIndex))) {
            const patternTrailer = key.slice(patternIndex + 1)
            if (name.length >= key.length && name.endsWith(patternTrailer) && patternKeyCompare(bestMatch, key) === 1 && key.lastIndexOf('*') === patternIndex) {
              bestMatch = key
              bestMatchSubpath = name.slice(patternIndex, name.length - patternTrailer.length)
            }
          }
        }
        if (bestMatch !== '') {
          const resolveResult = resolvePackageTarget(ctx, packageJSONUrl, imports[bestMatch], bestMatchSubpath as string, bestMatch, base, true, true, false, conditions)
          if (resolveResult !== null && resolveResult !== undefined) return resolveResult
        }
      }
    }
  }
  throw importNotDefined(name, packageJSONUrl, base)
}

/** Node's `packageResolve`: a bare specifier to the file a package gives for it, through its `exports` or, without them, its `main`. */
export function packageResolve (ctx: EsmContext, specifier: string, base: string | URL, conditions: ReadonlySet<string>): URL {
  if (ctx.canBeRequiredWithoutScheme(specifier)) return new URL(`node:${specifier}`)
  const baseUrl = typeof base === 'string' ? parseUrl(base) : base
  const { packageJSONUrl, packageJSONPath, packageSubpath } = getPackageJSONURL(ctx.fs, specifier, baseUrl)
  const packageConfig = readPackage(ctx.fs, packageJSONPath, { specifier, base })
  if (packageConfig.exports != null) return packageExportsResolve(ctx, packageJSONUrl, packageSubpath, packageConfig, base, conditions)
  if (packageSubpath === '.') return legacyMainResolve(ctx, packageJSONUrl, packageConfig, base)
  return new URL(packageSubpath, packageJSONUrl)
}

function isRelativeSpecifier (specifier: string): boolean {
  if (specifier[0] === '.') {
    if (specifier.length === 1 || specifier[1] === '/') return true
    if (specifier[1] === '.' && (specifier.length === 2 || specifier[2] === '/')) return true
  }
  return false
}

function shouldBeTreatedAsRelativeOrAbsolutePath (specifier: string): boolean {
  if (specifier === '') return false
  if (specifier[0] === '/') return true
  return isRelativeSpecifier(specifier)
}

function unsupportedRequest (specifier: string, base: string | URL, cause: unknown): Error {
  const error = codedError(TypeError, 'ERR_UNSUPPORTED_RESOLVE_REQUEST', `Failed to resolve module specifier "${specifier}" from "${String(base)}": Invalid relative URL or base scheme is not hierarchical.`)
  ;(error as { cause?: unknown }).cause = cause
  return error
}

/** Node's `moduleResolve`: a specifier against a base URL, to the URL of the file it names. */
export function moduleResolve (ctx: EsmContext, specifier: string, base: string | URL, conditions: ReadonlySet<string>): URL {
  const protocol = typeof base === 'string' ? base.slice(0, base.indexOf(':') + 1) : base.protocol
  const isData = protocol === 'data:'
  let resolved: URL
  if (shouldBeTreatedAsRelativeOrAbsolutePath(specifier)) {
    try {
      resolved = new URL(specifier, base)
    } catch (cause) {
      throw unsupportedRequest(specifier, base, cause)
    }
  } else if (protocol === 'file:' && specifier[0] === '#') {
    resolved = packageImportsResolve(ctx, specifier, typeof base === 'string' ? parseUrl(base) : base, conditions)
  } else {
    try {
      resolved = new URL(specifier)
    } catch (cause) {
      if (isData && !ctx.canBeRequiredWithoutScheme(specifier)) throw unsupportedRequest(specifier, base, cause)
      resolved = packageResolve(ctx, specifier, base, conditions)
    }
  }
  if (resolved.protocol !== 'file:') return resolved
  return finalizeResolution(ctx, resolved, base)
}

/** The conditions the ES module resolver uses by default. */
export const ESM_CONDITIONS: ReadonlySet<string> = new Set(['node', 'import', 'module-sync'])

/** Node's `defaultResolve`, to the resolved URL as text: what `findPackageJSON` asks of it for a relative, absolute or URL specifier. */
export function defaultResolve (ctx: EsmContext, specifier: string, parentURL: string): string {
  let parsedParentUrl: URL | undefined
  if (parentURL !== '') {
    try {
      parsedParentUrl = new URL(parentURL)
    } catch {
      parsedParentUrl = undefined
    }
  }
  let parsed: URL | undefined
  try {
    parsed = shouldBeTreatedAsRelativeOrAbsolutePath(specifier) ? new URL(specifier, parsedParentUrl) : new URL(specifier)
  } catch {
    parsed = undefined
  }
  if (parsed?.protocol === 'data:') return parsed.href
  if (parsed?.protocol === 'node:') return specifier
  let url: URL
  try {
    url = moduleResolve(ctx, specifier, parentURL, ESM_CONDITIONS)
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'ERR_UNSUPPORTED_DIR_IMPORT') {
      decorateErrorWithCommonJSHints(ctx, error as Error, specifier.startsWith('file://') ? fileURLToPath(specifier) : specifier, parentURL)
    }
    throw error
  }
  return url.href
}

/** Node's `decorateErrorWithCommonJSHints`: a "Did you mean" line on a not-found error when `require` would have found the file. */
function decorateErrorWithCommonJSHints (ctx: EsmContext, error: Error, specifier: string, parentURL: string): void {
  const found = ctx.resolveAsCommonJS?.(specifier, parentURL) ?? false
  if (found !== false && found !== specifier) {
    const endOfFirstLine = (error.stack ?? '').indexOf('\n')
    const hint = `Did you mean to import ${JSON.stringify(found)}?`
    if (error.stack !== undefined) error.stack = `${error.stack.slice(0, endOfFirstLine)}\n${hint}${error.stack.slice(endOfFirstLine)}`
    error.message += `\n${hint}`
  }
}

export { isRelativeSpecifier }
