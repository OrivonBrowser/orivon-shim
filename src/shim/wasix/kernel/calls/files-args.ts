// How the file calls read their arguments: a path out of the program's memory, the folder it starts from, and the bounds
// a program's own numbers are held to.

import { type GuestMemory, InvalidUtf8, type Iovec, unsigned } from '../../../wasi/memory.js'
import type { Call, OpenFile } from '../types.js'
import { DirectoryFile } from '../vfs/directory.js'
import { fail } from '../vfs/errno.js'
import { MAX_PATH } from '../vfs/walk.js'

/** Linux's `IOV_MAX`. */
const MAX_IOVECS = 1024
/** The most one `pwrite` gathers: the rest is the program's next call, as after any short write. */
const MAX_GATHERED = 1 << 26
const utf8 = new TextEncoder()

export function readPath (memory: GuestMemory, ptr: number, len: number): string {
  // UTF-8 takes at most four bytes for a character the limit counts as one or two.
  if (unsigned(len) > MAX_PATH * 4) fail('ENAMETOOLONG')
  try {
    return memory.string(ptr, len)
  } catch (error) {
    // Wasmer's answer for a name that is not UTF-8, which programs that try odd names expect.
    if (error instanceof InvalidUtf8) fail('EINVAL')
    throw error
  }
}

/** Writes at most `room` bytes of `text`, and answers how many. */
export function writeText (memory: GuestMemory, ptr: number, room: number, text: string): number {
  const bytes = utf8.encode(text).subarray(0, unsigned(room))
  memory.bytes(ptr, bytes.length).set(bytes)
  return bytes.length
}

export function fileOf (call: Call, fd: number): OpenFile {
  return call.process.fds.need(fd).file
}

/**
 * The absolute path of the folder `fd` is, which a relative path of the call starts from. A number the program started
 * a folder on also names that folder when the program has put something that is none there: the C library resolves its
 * paths against the number.
 */
export function baseOf (call: Call, fd: number): string {
  const file = call.process.fds.get(fd)?.file
  if (file instanceof DirectoryFile) return file.base()
  const folder = call.process.fds.preopens.get(fd)?.file
  if (folder instanceof DirectoryFile) return folder.base()
  if (file === undefined) fail('EBADF')
  fail('ENOTDIR')
}

export function iovecsOf (memory: GuestMemory, ptr: number, count: number): Iovec[] {
  if (unsigned(count) > MAX_IOVECS) fail('EINVAL')
  let room = MAX_GATHERED
  return memory.iovecs(ptr, count).map((iov) => {
    const len = Math.min(iov.len, room)
    room -= len
    return { ptr: iov.ptr, len }
  })
}

/** A file offset or length as a number: negative is EINVAL, and past what a number holds is EFBIG. */
export function offsetOf (value: bigint): number {
  if (value < 0n) fail('EINVAL')
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail('EFBIG')
  return Number(value)
}
