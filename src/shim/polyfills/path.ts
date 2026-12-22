// `path` and `path/posix` module target (module-map.ts): Node 24.11.1's own `path.posix` (path-node.ts), with `posix`
// pointing back at this same module, `win32` its Windows flavour from the same file, and `matchesGlob` minimatch's
// (path-glob.ts).

import { nodeModule } from './module-proxy.js'
import { pinNames } from '../pin-names.js'
import { posix as posixFlavour, win32 } from './path-node.js'

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/path.js'

export const {
  basename, delimiter, dirname, extname, format, isAbsolute, join, matchesGlob, normalize, parse, relative, resolve,
  sep, toNamespacedPath
} = posixFlavour

/** The legacy name of `toNamespacedPath`. */
export const _makeLong = toNamespacedPath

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
// A bundle renames the function `format` is bound from, so the bound function keeps the name Node gives it.
export default pinNames(path, { format: 'bound _format', 'posix.format': 'bound _format', 'win32.format': 'bound _format' })
