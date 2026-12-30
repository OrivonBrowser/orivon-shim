// The errno numbers a kernel function answers, and the failure it throws to answer one.

import { PathError } from '../../wasi/fds.js'
import { E } from '../errno.js'

export { E }

/** Throws the failure that answers `errno`, where a value is wanted. */
export function refuse (errno: number): never {
  throw fail(errno)
}

/** "Not now", which every program with sockets that do not wait is told all the time: making an error costs more than most calls, for a stack nobody reads. */
const AGAIN = new PathError(E.AGAIN as number)

/** The failure that answers `errno`: throw it from any kernel function. */
export function fail (errno: number): PathError {
  return errno === E.AGAIN ? AGAIN : new PathError(errno)
}
