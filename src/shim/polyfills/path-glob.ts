// `path.matchesGlob`: whether a path matches a glob pattern, by the minimatch call Node 24.11.1 makes in
// lib/internal/fs/glob.js, with the same options. `windows` picks the pattern rules of `path.win32` or of `path.posix`.

import { minimatch, type MinimatchOptions } from 'minimatch'
import { invalidArgType } from '../arg-errors.js'

export function matchGlobPattern (path: string, pattern: string, windows: boolean): boolean {
  if (typeof path !== 'string') throw invalidArgType('path', 'of type string', path)
  if (typeof pattern !== 'string') throw invalidArgType('pattern', 'of type string', pattern)
  return minimatch(path, pattern, {
    // Node reads the host here: case-insensitive on macOS and Windows. The guest is Linux, which is case-sensitive.
    nocase: false,
    windowsPathsNoEscape: true,
    nonegate: true,
    nocomment: true,
    optimizationLevel: 2,
    // minimatch tests only for 'win32'; its type does not list the 'posix' Node passes.
    platform: (windows ? 'win32' : 'posix') as NonNullable<MinimatchOptions['platform']>,
    nocaseMagicOnly: true
  })
}
