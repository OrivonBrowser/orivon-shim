// `path` and `path/posix` module target (module-map.ts): path-browserify, which is POSIX path handling, with `posix`
// pointing back at this same module. `win32` is Node's own Windows flavour (path-win32.ts) and `matchesGlob` is
// minimatch's (path-glob.ts).

import pathBrowserify from 'path-browserify'
import { nodeModule } from './module-proxy.js'
import { matchGlobPattern } from './path-glob.js'
import { win32 } from './path-win32.js'

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/path.js'

export const {
  basename, delimiter, dirname, extname, format, isAbsolute, join, normalize, parse, relative, resolve, sep
} = pathBrowserify

export function toNamespacedPath (path: string): string { return path }

/** The legacy name of `toNamespacedPath`. */
export const _makeLong = toNamespacedPath

export function matchesGlob (path: string, pattern: string): boolean {
  return matchGlobPattern(path, pattern, false)
}

export { win32 }

// The members in the order Node lists them.
const members = {
  resolve, normalize, isAbsolute, join, relative, toNamespacedPath, dirname, basename, extname, format, parse, matchesGlob,
  sep, delimiter, win32, posix: undefined as unknown, _makeLong
}
const path: typeof members = nodeModule('path', members)
members.posix = path
win32.posix = path

export const posix = path
export default path
