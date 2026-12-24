// The errno numbers a kernel function answers, and the failure it throws to answer one.

import { PathError } from '../../wasi/fds.js'
import { E } from '../errno.js'

export { E }

/** Throws the failure that answers `errno`, where a value is wanted. */
export function refuse (errno: number): never {
  throw fail(errno)
}

/** The failure that answers `errno`: throw it from any kernel function. */
export function fail (errno: number): PathError {
  return new PathError(errno)
}
