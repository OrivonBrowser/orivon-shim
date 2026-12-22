// A regular file given as `stdin`, `stdout` or `stderr` is that file to the program, as in Node: it can be sized, sought,
// and read or written at a position. The calls a descriptor answers are over the shim's `fs` and its cursor, so what the
// program reads or writes moves the cursor the caller's own `fs` calls use.

import { fsyncSync } from '../fs/durability.js'
import { fileOf, fstatSync, readSync, writeSync } from '../fs/handle.js'
import { ftruncateSync } from '../fs/truncate.js'
import { Errno } from './errno.js'
import { inodeFor } from './fds.js'
import { Filetype, type GuestMemory } from './memory.js'
import { Fdflags, Whence, fileRights } from './preview1/flags.js'
import { msToNs } from './time.js'

/** A call answered for the file open as `fd`; its errors are fs errors, which the caller turns into an errno. */
export type FileCall = (fd: number, ...args: never[]) => number

export function isRegularFile (fd: number): boolean {
  if (fd <= 2) return false
  try {
    return fstatSync(fd).isFile()
  } catch {
    return false
  }
}

/** The descriptor's cursor, moved by `to - where it is`; with no `to`, only read. */
function cursorAt (fd: number, to?: number): number {
  let position = 0
  fileOf(fd)?.cursor.runSync(null, (at) => {
    position = to ?? at
    return position - at
  })
  return position
}

function offsetOf (value: bigint): number | undefined {
  return value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : undefined
}

export function fileCalls (memory: GuestMemory): Readonly<Record<string, FileCall>> {
  const readInto = (fd: number, iovsPtr: number, iovsLen: number, position: number | null, countPtr: number): number => {
    const iovecs = memory.iovecs(iovsPtr, iovsLen)
    const buffer = new Uint8Array(iovecs.reduce((sum, iov) => sum + iov.len, 0))
    const count = buffer.length === 0 ? 0 : readSync(fd, buffer, 0, buffer.length, position)
    memory.u32(countPtr, memory.scatter(iovecs, buffer.subarray(0, count)))
    return Errno.SUCCESS
  }
  const writeFrom = (fd: number, iovsPtr: number, iovsLen: number, position: number | null, countPtr: number): number => {
    const data = memory.gather(memory.iovecs(iovsPtr, iovsLen))
    let done = 0
    while (done < data.length) done += writeSync(fd, data, done, data.length - done, position === null ? null : position + done)
    memory.u32(countPtr, done)
    return Errno.SUCCESS
  }
  const calls = {
    fd_read: (fd: number, iovsPtr: number, iovsLen: number, countPtr: number) => readInto(fd, iovsPtr, iovsLen, null, countPtr),
    fd_write: (fd: number, iovsPtr: number, iovsLen: number, countPtr: number) => writeFrom(fd, iovsPtr, iovsLen, null, countPtr),
    fd_pread: (fd: number, iovsPtr: number, iovsLen: number, offset: bigint, countPtr: number) => {
      const position = offsetOf(offset)
      return position === undefined ? Errno.INVAL : readInto(fd, iovsPtr, iovsLen, position, countPtr)
    },
    fd_pwrite: (fd: number, iovsPtr: number, iovsLen: number, offset: bigint, countPtr: number) => {
      const position = offsetOf(offset)
      return position === undefined ? Errno.INVAL : writeFrom(fd, iovsPtr, iovsLen, position, countPtr)
    },
    fd_seek: (fd: number, offset: bigint, whence: number, resultPtr: number) => {
      if (whence !== Whence.SET && whence !== Whence.CUR && whence !== Whence.END) return Errno.INVAL
      const base = whence === Whence.SET ? 0 : whence === Whence.CUR ? cursorAt(fd) : fstatSync(fd).size
      const position = offsetOf(BigInt(base) + offset)
      if (position === undefined) return Errno.INVAL
      memory.u64(resultPtr, BigInt(cursorAt(fd, position)))
      return Errno.SUCCESS
    },
    fd_tell: (fd: number, resultPtr: number) => {
      memory.u64(resultPtr, BigInt(cursorAt(fd)))
      return Errno.SUCCESS
    },
    fd_filestat_get: (fd: number, ptr: number) => {
      const stat = fstatSync(fd)
      memory.filestat(ptr, { ino: inodeFor(fileOf(fd)?.path ?? ''), filetype: Filetype.REGULAR_FILE, size: BigInt(stat.size), mtimNs: msToNs(stat.mtimeMs) })
      return Errno.SUCCESS
    },
    fd_fdstat_get: (fd: number, ptr: number) => {
      const flags = fileOf(fd)?.flags ?? 'r'
      const readable = flags.includes('+') || flags.includes('r')
      const writable = flags.includes('+') || flags.includes('w') || flags.includes('a')
      memory.fdstat(ptr, { filetype: Filetype.REGULAR_FILE, flags: flags.includes('a') ? Fdflags.APPEND : 0, rightsBase: fileRights(readable, writable), rightsInheriting: 0n })
      return Errno.SUCCESS
    },
    fd_filestat_set_size: (fd: number, size: bigint) => {
      const length = offsetOf(size)
      if (length === undefined) return Errno.INVAL
      ftruncateSync(fd, length)
      return Errno.SUCCESS
    },
    fd_allocate: (fd: number, offset: bigint, length: bigint) => {
      const end = offsetOf(offset + length)
      if (end === undefined || length <= 0n) return Errno.INVAL
      if (end > fstatSync(fd).size) ftruncateSync(fd, end)
      return Errno.SUCCESS
    },
    fd_sync: (fd: number) => {
      fsyncSync(fd)
      return Errno.SUCCESS
    },
    fd_datasync: (fd: number) => {
      fsyncSync(fd)
      return Errno.SUCCESS
    },
    fd_advise: () => Errno.SUCCESS
  }
  return calls as unknown as Record<string, FileCall>
}
