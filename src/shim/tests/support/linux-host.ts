// The shim answers as Node on Linux. A test that holds it to the running Node's answer, where that answer depends on the
// host system, asks the running Node as Node on Linux. On a Windows host, while `run` runs, `process.platform` reads
// 'linux' (Node's tty `getColorDepth` asks it at each call: on win32 it answers from the Windows build, 24 bits on
// Windows 10, where on Linux an empty environment has 1), and `process.cwd()` gives the working directory as a POSIX
// path, with forward slashes and no drive, the form Node's own `path.posix` resolves against on that host (`inspect`
// greys that directory in a coloured stack; `pathToFileURL` resolves a relative path against it), and `path.sep` is
// '/' (Node's `pathToFileURL` adds back a trailing slash by comparing with it, so on win32 it answers `file:////` for
// '/' where Node on Linux answers `file:///`). On any other host it changes nothing.

import nodePath from 'node:path'

/** Runs `run` with the running Node answering as Node on Linux would, and puts the host's own answers back. */
export function asLinuxHost<T> (run: () => T): T {
  if (process.platform !== 'win32') return run()
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
  const ownCwd = Object.getOwnPropertyDescriptor(process, 'cwd')
  const sep = nodePath.sep
  const forward = process.cwd().replace(/\\/g, '/')
  const directory = forward.slice(Math.max(0, forward.indexOf('/')))
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
  Object.defineProperty(process, 'cwd', { value: () => directory, writable: true, configurable: true, enumerable: ownCwd?.enumerable ?? false })
  ;(nodePath as { sep: string }).sep = '/'
  try {
    return run()
  } finally {
    Object.defineProperty(process, 'platform', platform)
    ;(nodePath as { sep: string }).sep = sep
    if (ownCwd === undefined) delete (process as { cwd?: unknown }).cwd
    else Object.defineProperty(process, 'cwd', ownCwd)
  }
}
