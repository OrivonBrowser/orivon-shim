// Node 24.11.1's reading of `package.json` for module resolution (lib/internal/modules/package_json_reader.js and the
// reader behind it): the nearest parent package, the package scope of a URL, the package a bare specifier names, and
// `module.findPackageJSON`. Every function takes the file helper it reads through, so the same code runs over the app's own
// fs in a page and over a real disk in a test. Node's primordials are written as the methods they call, and its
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

import { isAbsolute, resolve } from 'path/posix'
import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { fileURLToPath } from './url.js'

/** What resolution asks of a file system: the app's own folder in a page, a real disk in a test. */
export interface ResolveFs {
  /** Node's `internalModuleStat`: 0 for anything that exists and is not a directory, 1 for a directory, a negative number for the rest. */
  readonly stat: (path: string) => number
  /** The file's text, or `undefined` when nothing readable is there. */
  readonly readText: (path: string) => string | undefined
  /** The path with its links followed, or the path itself where it has none to follow. */
  readonly realpath: (path: string) => string
  /** Whether a failure of the calls above says there is no folder of the app's own to search at all, not that one path is missing. */
  readonly noFolder?: (error: unknown) => boolean
}

/** A `package.json` as Node reads it: only the fields resolution looks at, each only when it has the type Node accepts. */
export interface PackageConfig {
  readonly name?: string
  readonly main?: string
  readonly type?: 'commonjs' | 'module'
  readonly imports?: unknown
  readonly exports?: unknown
  readonly exists: boolean
  /** The path of the `package.json`, also where there is none: the one a search ended at. */
  readonly pjsonPath: string
}

/** Where a package was read from, for the message of a file that is not valid JSON. */
export interface ReadContext {
  readonly specifier: string
  readonly base: URL | string
}

export interface NearestPackage {
  readonly data: PackageConfig
  /** The path of the `package.json`. */
  readonly path: string
}

export function moduleNotFound (path: string, base: string, exactUrl?: string): Error & { code: string } {
  const error = codedError(Error, 'ERR_MODULE_NOT_FOUND', `Cannot find ${exactUrl !== undefined ? 'module' : 'package'} '${path}' imported from ${base}`)
  if (exactUrl !== undefined) (error as { url?: string }).url = exactUrl
  return error
}

function invalidPackageConfig (path: string, context?: ReadContext): Error & { code: string } {
  if (context === undefined) return codedError(Error, 'ERR_INVALID_PACKAGE_CONFIG', `Invalid package config ${path}.`)
  const base = typeof context.base === 'string' ? context.base : context.base.href
  return codedError(Error, 'ERR_INVALID_PACKAGE_CONFIG', `Invalid package config ${path} while importing "${context.specifier}" from ${fileURLToPath(base)}.`)
}

/** A path as a `file:` URL, as Node's `pathToFileURL` makes one: the trailing slash of a folder stays, and the five characters a URL's pathname leaves literal are escaped. */
export function fileUrlOf (path: string): URL {
  let resolved = resolve(path)
  if (path.endsWith('/') && !resolved.endsWith('/')) resolved += '/'
  const url = new URL('file://')
  url.pathname = resolved.replace(/%/g, '%25').replace(/\\/g, '%5C').replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/\t/g, '%09')
  return url
}

/** `new URL(input, base)`, or Node's `ERR_INVALID_URL` where the platform refuses. */
export function parseUrl (input: string, base?: string | URL): URL {
  try {
    return base === undefined ? new URL(input) : new URL(input, base)
  } catch {
    const error = codedError(TypeError, 'ERR_INVALID_URL', 'Invalid URL') as TypeError & { code: string, input: string, base?: string }
    error.input = input
    if (base !== undefined) error.base = String(base)
    throw error
  }
}

/** The platform's `URL.canParse`, where it has one. */
export function canParseUrl (input: string, base?: string | URL): boolean {
  try {
    if (base === undefined) void new URL(input)
    else void new URL(input, base)
    return true
  } catch {
    return false
  }
}

function fieldOf (value: unknown): unknown {
  return typeof value === 'string' || (typeof value === 'object' && value !== null) ? value : undefined
}

/** Node's `read(jsonPath)`: the file's fields when it exists, `exists: false` when it does not, and `ERR_INVALID_PACKAGE_CONFIG` when it is not a JSON object. */
export function readPackage (fs: ResolveFs, jsonPath: string, context?: ReadContext): PackageConfig {
  const text = fs.readText(jsonPath)
  if (text === undefined) return { exists: false, pjsonPath: jsonPath }
  let parsed: unknown
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text)
  } catch {
    throw invalidPackageConfig(jsonPath, context)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw invalidPackageConfig(jsonPath, context)
  const fields = parsed as Record<string, unknown>
  const imports = fieldOf(fields.imports)
  const exports = fieldOf(fields.exports)
  return {
    ...(typeof fields.name === 'string' ? { name: fields.name } : {}),
    ...(typeof fields.main === 'string' ? { main: fields.main } : {}),
    ...(fields.type === 'commonjs' || fields.type === 'module' ? { type: fields.type } : {}),
    ...(imports !== undefined ? { imports } : {}),
    ...(exports !== undefined ? { exports } : {}),
    exists: true,
    pjsonPath: jsonPath
  }
}

/** The nearest `package.json` above `checkPath`, stopping at a `node_modules` folder and at the root. */
function findParentPackageJSON (fs: ResolveFs, checkPath: string): string | undefined {
  const rootSeparatorIndex = checkPath.indexOf('/')
  let separatorIndex: number
  do {
    separatorIndex = checkPath.lastIndexOf('/')
    checkPath = checkPath.slice(0, separatorIndex)
    if (checkPath.endsWith('/node_modules')) return undefined
    const candidate = `${checkPath}/package.json`
    if (fs.stat(candidate) === 0) return candidate
  } while (separatorIndex > rootSeparatorIndex)
  return undefined
}

/** Node's `getNearestParentPackageJSON(checkPath)`: the package a file belongs to, `undefined` when none does. */
export function getNearestParentPackageJSON (fs: ResolveFs, checkPath: string): NearestPackage | undefined {
  const found = findParentPackageJSON(fs, checkPath)
  if (found === undefined) return undefined
  const data = readPackage(fs, found)
  return data.exists ? { data, path: found } : undefined
}

/** Node's `getPackageScopeConfig(resolved)`: the `package.json` that governs a URL, or the path of the last one looked for when there is none. */
export function getPackageScopeConfig (fs: ResolveFs, resolved: string | URL): PackageConfig {
  let packageJsonUrl = parseUrl('./package.json', resolved)
  for (;;) {
    if (packageJsonUrl.pathname.endsWith('node_modules/package.json')) break
    const path = fileURLToPath(packageJsonUrl)
    const config = readPackage(fs, path)
    if (config.exists) return config
    const last = packageJsonUrl.pathname
    packageJsonUrl = new URL('../package.json', packageJsonUrl)
    if (packageJsonUrl.pathname === last) break
  }
  return { exists: false, pjsonPath: fileURLToPath(packageJsonUrl) }
}

const invalidPackageNameRegEx = /^\.|%|\\/

/** The package a specifier names and the subpath inside it (`.` when none). */
export function parsePackageName (specifier: string, base: string | URL): { packageName: string, packageSubpath: string, isScoped: boolean } {
  let separatorIndex = specifier.indexOf('/')
  let validPackageName = true
  let isScoped = false
  if (specifier[0] === '@') {
    isScoped = true
    if (separatorIndex === -1 || specifier.length === 0) validPackageName = false
    else separatorIndex = specifier.indexOf('/', separatorIndex + 1)
  }
  const packageName = separatorIndex === -1 ? specifier : specifier.slice(0, separatorIndex)
  if (invalidPackageNameRegEx.exec(packageName) !== null) validPackageName = false
  if (!validPackageName) {
    throw codedError(TypeError, 'ERR_INVALID_MODULE_SPECIFIER', `Invalid module "${specifier}" is not a valid package name imported from ${fileURLToPath(base)}`)
  }
  return { packageName, packageSubpath: `.${separatorIndex === -1 ? '' : specifier.slice(separatorIndex)}`, isScoped }
}

/** Node's `getPackageJSONURL(specifier, base)`: the `package.json` of the package a bare specifier names, found through the package's own scope and then every `node_modules` folder above `base`. */
export function getPackageJSONURL (fs: ResolveFs, specifier: string, base: URL): { packageJSONUrl: URL, packageJSONPath: string, packageSubpath: string } {
  const { packageName, packageSubpath, isScoped } = parsePackageName(specifier, base)
  const packageConfig = getPackageScopeConfig(fs, base)
  if (packageConfig.exists && packageConfig.exports != null && packageConfig.name === packageName) {
    const packageJSONPath = packageConfig.pjsonPath
    return { packageJSONUrl: fileUrlOf(packageJSONPath), packageJSONPath, packageSubpath }
  }
  let packageJSONUrl = parseUrl(`./node_modules/${packageName}/package.json`, base)
  let packageJSONPath = fileURLToPath(packageJSONUrl)
  let lastPath: string | undefined
  do {
    const stat = fs.stat(packageJSONPath.slice(0, packageJSONPath.length - 13))
    if (stat !== 1) {
      lastPath = packageJSONPath
      packageJSONUrl = parseUrl(`${isScoped ? '../' : ''}../../../node_modules/${packageName}/package.json`, packageJSONUrl)
      packageJSONPath = fileURLToPath(packageJSONUrl)
      continue
    }
    return { packageJSONUrl, packageJSONPath, packageSubpath }
  } while (packageJSONPath.length !== lastPath.length)
  throw moduleNotFound(packageName, fileURLToPath(base))
}

/** What `findPackageJSON` needs of the resolution of a path or URL specifier: the file URL it names, as the ES module resolver gives it. */
export type ResolveFileUrl = (specifier: string, parentUrl: string) => string

function isUrlLike (value: unknown): value is URL {
  const candidate = value as { href?: unknown, protocol?: unknown, auth?: unknown, path?: unknown } | null | undefined
  return Boolean(candidate?.href) && Boolean(candidate?.protocol) && candidate?.auth === undefined && candidate?.path === undefined
}

/** `module.findPackageJSON(specifier, base)`: the path of the `package.json` of the package a specifier belongs to, `undefined` when it has none. */
export function findPackageJSON (fs: ResolveFs, resolveFileUrl: ResolveFileUrl, args: readonly unknown[]): string | undefined {
  if (args.length === 0) throw codedError(TypeError, 'ERR_MISSING_ARGS', 'The "specifier" argument must be specified')
  let specifier: string
  try {
    specifier = `${args[0] as string}`
  } catch {
    throw invalidArgType('specifier', 'of type string', args[0])
  }
  const base = args.length > 1 && args[1] !== undefined ? args[1] : 'data:'
  let parentURL: URL | string = base as string
  if (!isUrlLike(base)) {
    if (typeof base !== 'string') throw invalidArgType('base', 'of type string', base)
    parentURL = isAbsolute(base) ? fileUrlOf(base) : parseUrl(base)
  } else {
    parentURL = base
  }
  if (specifier !== '' && specifier[0] !== '.' && specifier[0] !== '/' && !canParseUrl(specifier)) {
    return getPackageJSONURL(fs, specifier, parentURL instanceof URL ? parentURL : parseUrl(parentURL)).packageJSONPath
  }
  const resolvedTarget = resolveFileUrl(specifier, `${String(parentURL)}`)
  return getNearestParentPackageJSON(fs, fileURLToPath(resolvedTarget))?.path
}
