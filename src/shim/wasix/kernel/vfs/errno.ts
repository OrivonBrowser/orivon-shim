// The errnos the file calls answer, by POSIX name: a refusal is thrown as the PathError the kernel turns into the call's
// result.

import { errnoFor } from '../../../wasi/errno.js'
import { PathError } from '../../../wasi/fds.js'

export type ErrnoName =
  | 'EACCES' | 'EBADF' | 'EBUSY' | 'EEXIST' | 'EFBIG' | 'EILSEQ' | 'EINVAL' | 'EIO' | 'EISDIR' | 'ELOOP' | 'ENAMETOOLONG'
  | 'EMFILE' | 'ENFILE' | 'ENOENT' | 'ENOSPC' | 'ENOTDIR' | 'ENOTEMPTY' | 'ENOTSUP' | 'ENXIO' | 'EPERM' | 'ERANGE' | 'EROFS' | 'ESPIPE' | 'ESTALE' | 'ETXTBSY' | 'EXDEV'

export function errnoOf (name: ErrnoName): number {
  return errnoFor({ code: name })
}

export function fail (name: ErrnoName): never {
  throw new PathError(errnoOf(name))
}

/** The errno a failed call carried, from a PathError or from an orivon.* rejection. */
export function errnoIn (error: unknown): number {
  return error instanceof PathError ? error.errno : errnoFor(error)
}

export function isErrno (error: unknown, name: ErrnoName): boolean {
  return errnoIn(error) === errnoOf(name)
}
