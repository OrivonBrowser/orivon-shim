// How the file calls read their arguments: a path out of the program's memory, the folder it starts from, and the bounds
// a program's own numbers are held to.

import { type GuestMemory, type Iovec, unsigned } from '../../../wasi/memory.js'
import type { Call, OpenFile } from '../types.js'
import { E, fail as failNumber } from '../errno.js'
import { DirectoryFile } from '../vfs/directory.js'
import { fail } from '../vfs/errno.js'
import { MAX_PATH } from '../vfs/walk.js'
import { bytesOfText, textOfBytes } from '../../../fs/name-bytes.js'

/** Linux's `IOV_MAX`. */
const MAX_IOVECS = 1024
/** The most one `pwrite` gathers: the rest is the program's next call, as after any short write. */
const MAX_GATHERED = 1 << 26

export function readPath (memory: GuestMemory, ptr: number, len: number): string {
  // UTF-8 takes at most four bytes for a character the limit counts as one or two.
  if (unsigned(len) > MAX_PATH * 4) fail('ENAMETOOLONG')
  // A name is bytes to Linux: one that is not UTF-8 is a name like any other (../../../fs/name-bytes.ts).
  return textOfBytes(memory.bytes(ptr, len))
}

/** Writes at most `room` bytes of `text`, and answers how many. */
export function writeText (memory: GuestMemory, ptr: number, room: number, text: string): number {
  const bytes = bytesOfText(text).subarray(0, unsigned(room))
  memory.bytes(ptr, bytes.length).set(bytes)
  return bytes.length
}

/** What `fd_fdstat_set_rights` took from this descriptor is refused. A number that is no descriptor is left to the call. */
export function needRight (call: Call, fd: number, right: bigint): void {
  const rights = call.fds.get(fd)?.rights
  if (rights !== undefined && (rights.base & right) === 0n) throw failNumber(E.NOTCAPABLE)
}

export function fileOf (call: Call, fd: number): OpenFile {
  return call.fds.need(fd).file
}

/**
 * The absolute path of the folder `fd` is, which a relative path of the call starts from. A number the program started
 * a folder on also names that folder when the program has put something that is none there: the C library resolves its
 * paths against the number.
 */
export function baseOf (call: Call, fd: number): string {
  const file = call.fds.get(fd)?.file
  if (file instanceof DirectoryFile) return file.base()
  const folder = call.fds.preopens.get(fd)?.file
  if (folder instanceof DirectoryFile) return folder.base()
  if (file === undefined) fail('EBADF')
  fail('ENOTDIR')
}

/**
 * A length is a signed size on Linux, so one past what that holds is EINVAL before any buffer is looked at. Address 0
 * is nothing a program owns, though WebAssembly would read it.
 */
export function ownedIovecs (iovecs: Iovec[]): Iovec[] {
  if (iovecs.some((iov) => iov.len > 0x7fffffff)) fail('EINVAL')
  if (iovecs.some((iov) => iov.ptr === 0 && iov.len > 0)) throw failNumber(E.FAULT)
  return iovecs
}

export function iovecsOf (memory: GuestMemory, ptr: number, count: number): Iovec[] {
  if (unsigned(count) > MAX_IOVECS) fail('EINVAL')
  let room = MAX_GATHERED
  return ownedIovecs(memory.iovecs(ptr, count)).map((iov) => {
    memory.bytes(iov.ptr, iov.len)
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

/** The offset `pread` and `pwrite` pass on: a device has none, so any that is not negative is as good as 0. */
export function devicesOwn (file: { readonly kind: string }, offset: bigint): number {
  return file.kind === 'device' && offset >= 0n ? 0 : offsetOf(offset)
}
