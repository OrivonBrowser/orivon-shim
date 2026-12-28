// The directory a child starts in: its parent's, or `options.cwd` read against that one.

import { resolve } from 'path/posix'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { fileURLToPath } from '../polyfills/url-file.js'

/** The directory this realm's `process` is in; the virtual root where the realm's `process` is not the shim's, whose directory is no path of the app's files. */
export function processDirectory (): string {
  const directory = (globalThis as { process?: { cwd?: () => string } }).process?.cwd?.()
  if (directory === undefined) return VIRTUAL_ROOT
  return directory === VIRTUAL_ROOT || directory.startsWith(`${VIRTUAL_ROOT}/`) ? directory : VIRTUAL_ROOT
}

/** `cwd` as `spawn` and `fork` take it, a path or a `file:` URL, made absolute in the form it was named; with none, the parent's own directory. */
export function childDirectory (cwd: string | URL | Uint8Array | null | undefined): string {
  if (cwd === undefined || cwd === null || cwd === '') return processDirectory()
  const path = cwd instanceof URL ? fileURLToPath(cwd, { windows: false }) : cwd instanceof Uint8Array ? new TextDecoder().decode(cwd) : cwd
  return resolve(processDirectory(), path)
}
