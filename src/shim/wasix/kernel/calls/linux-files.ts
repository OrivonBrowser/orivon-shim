// How the Linux file calls read their arguments: a number, a pointer, a path and the folder it starts from.

import type { Call } from '../types.js'
import { MAX_PATH } from '../vfs/walk.js'
import { baseOf, readPath } from './files-args.js'

/** The C library's value (`fcntl.h`). */
const AT_FDCWD = -2

export const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
export const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

/** The length of the NUL-ended string at `ptr`, at most `most` bytes: longer is ENAMETOOLONG. */
export function lengthAt (call: Call, ptr: number, most: number): number {
  for (let length = 0; length <= most; length++) {
    if (call.memory.readU8(ptr + length) === 0) return length
  }
  return most + 1
}

export function pathAt (call: Call, ptr: bigint): string {
  const at = pointer(ptr)
  return readPath(call.memory, at, lengthAt(call, at, MAX_PATH * 4))
}

/** The folder a path of `dirfd` starts from. */
export function from (call: Call, dirfd: bigint, path: string): string {
  const fd = int(dirfd)
  if (path.startsWith('/') || fd === AT_FDCWD) return call.process.cwd
  return baseOf(call, fd)
}
