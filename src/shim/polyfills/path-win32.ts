// `path/win32` module target (module-map.ts): the same object as `path.win32`, Node 24.11.1's own Windows flavour
// (path-node.ts), with its members as named exports. `path.ts` is imported for its side effect: it points `win32.posix`
// at the `path` module.

import { posix, win32 } from './path.js'

export const {
  _makeLong, basename, delimiter, dirname, extname, format, isAbsolute, join, matchesGlob, normalize, parse, relative, resolve,
  sep, toNamespacedPath
} = win32

export { posix, win32 }

export default win32
