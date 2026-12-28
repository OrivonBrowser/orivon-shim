// Where the file a program names is loaded from, one rule for `fork` and `new Worker` (node-program.ts applies the same
// one to `node <file>`): relative to the working folder, or an absolute path below the virtual root, or a `file:` URL of
// one, is the address the build bundled it at, else the address the site serves at that place below the app's folder.

import { resolve } from 'path/posix'
import { refuseShim } from '../errors.js'
import { servedAddress } from '../polyfills/page-file-url.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { servedPath } from './node-program.js'
import { fileURLToPath } from '../polyfills/url-file.js'

export interface ModuleAddress {
  readonly url: string
  /** The absolute path the program named; undefined for an address that names no file. */
  readonly file?: string
  /** The build bundled the file, or served it under this name: nothing else can stand there. */
  readonly built: boolean
}

export function moduleAddress (modulePath: string | URL, cwd: string | undefined, origin: string, api: string, subject: string): ModuleAddress {
  const named = modulePath instanceof URL
    ? (modulePath.protocol === 'file:' ? fileURLToPath(modulePath, { windows: false }) : undefined)
    // `//host/x` is an address of another host, not a path.
    : (modulePath.startsWith('//') ? undefined : modulePath)
  const given = cwd ?? globalThis.process?.cwd?.() ?? VIRTUAL_ROOT
  const folder = given === VIRTUAL_ROOT || given.startsWith(`${VIRTUAL_ROOT}/`) ? given : VIRTUAL_ROOT
  const file = named === undefined ? undefined : resolve(folder, named)
  // A page address may stand for a script the build bundled, where a file only exports it for a thread (child-modules.ts).
  const built = file === undefined ? (modulePath instanceof URL ? servedAddress(modulePath.href) : undefined) : servedAddress(file) ?? servedAddress(named as string)
  const address = built ?? (file === undefined ? (modulePath instanceof URL ? modulePath.pathname : modulePath) : servedPath(file).replaceAll('?', '%3F').replaceAll('#', '%23'))
  const url = new URL(address, origin)
  if (url.origin !== new URL(origin).origin) throw refuseShim(api, 'not-applicable', `${subject} must come from the app's own origin`)
  return { url: url.href, built: built !== undefined, ...(file === undefined ? {} : { file }) }
}
