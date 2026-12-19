// The deprecated `fs.exists(path, callback)`: `access` with `F_OK`, and the callback hears one boolean, never an error.
// A path that is not a string, a Buffer or a URL is not an error either: Node answers it `false`, from the call itself.

import { callbackArgument, validatedPath } from './argument-checks.js'
import { doAccess } from './core.js'
import type { PathLike } from './errors.js'
import { fromEventLoop } from '../uncaught.js'

export function exists (path: PathLike, callback: (exists: boolean) => void): void {
  const done = callbackArgument<(exists: boolean) => void>(callback)
  try {
    validatedPath(path)
  } catch {
    done(false)
    return
  }
  doAccess(path).then(
    () => { fromEventLoop(() => { done(true) }) },
    () => { fromEventLoop(() => { done(false) }) }
  )
}

/** `util.promisify(fs.exists)` answers a promise of the boolean, as Node's does: the callback has no error to reject with. */
Object.defineProperty(exists, Symbol.for('nodejs.util.promisify.custom'), {
  value: {
    exists (path: PathLike): Promise<boolean> {
      return new Promise((resolve) => { exists(path, resolve) })
    }
  }.exists
})
