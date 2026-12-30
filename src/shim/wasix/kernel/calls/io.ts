// Reading and writing any open file, and the descriptors themselves: copies, flags, close-on-exec, closing.

import { HIDDEN_FOLDERS } from '../descriptors.js'
import { asyncChanged } from '../events/sigio.js'
import { type Iovec, unsigned } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import { LIMITS } from '../limits.js'
import { RIGHT_FD_READ, RIGHT_FD_WRITE } from '../stream.js'
import type { KernelProcess } from '../process.js'
import type { Call, CallFamily, Descriptor } from '../types.js'
import { RegularFile } from '../vfs/file.js'
import { vfsFor } from '../vfs/index.js'
import { MAX_READ, Positioned } from '../vfs/positioned.js'
import { pieceRead } from '../bytes.js'
import { gatherAt } from '../pieces.js'
import { needRight, ownedIovecs } from './files-args.js'
import { Rights } from '../../../wasi/preview1/flags.js'

/** preview1's fdflags, and `O_ASYNC` (0x20 in the C library's headers), which `SIGIO` is sent for. */
const FDSTAT_FLAGS = 0x3f
const CLOEXEC = 1

function rightsOf (descriptor: Descriptor): { readonly base: bigint, readonly inheriting: bigint } {
  return descriptor.rights ?? descriptor.file.rights
}

/** The most one call of Linux moves. */
const MOST_MOVED = 0x7ffff000

/** A regular file is read and written whole, as on Linux, a piece at a time so that no copy is large. Answers how much was moved. */
async function inPieces (all: number, piece: number, move: (at: number, length: number) => Promise<number>): Promise<number> {
  let done = 0
  do {
    const length = Math.min(all - done, piece)
    const moved = await move(done, length).catch((error: unknown) => { if (done === 0) throw error; return -1 })
    if (moved < 0) break
    done += moved
    if (moved < length) break
  } while (done < all)
  return done
}

/** The buffers a read or a write names, with their total, and the pointers checked before anything is done. */
function buffers (call: Call, iovsPtr: number, count: number, sizePtr: number): { iovecs: Iovec[], total: number, all: number } {
  if (unsigned(count) > LIMITS.iovecs) throw fail(E.INVAL)
  const iovecs = ownedIovecs(call.memory.iovecs(iovsPtr, count))
  let total = 0
  for (const iov of iovecs) {
    call.memory.bytes(iov.ptr, iov.len)
    total += iov.len
  }
  call.memory.bytes(sizePtr, 4)
  return { iovecs, total: Math.min(total, LIMITS.transferBytes), all: Math.min(total, MOST_MOVED) }
}

/** Gives `fd` fewer rights than its file has, which the program's threads know nothing of: they ask here from then on. */
function limit (call: Call, fd: number, rights: { readonly base: bigint, readonly inheriting: bigint }): void {
  call.fds.need(fd).rights = rights
  call.fds.reads?.put(fd, undefined)
}

async function duplicate (call: Call, fd: number, minimum: number, closeOnExec: boolean, resultPtr: number): Promise<number> {
  const source = call.fds.need(fd)
  if (unsigned(minimum) >= call.fds.limit) throw fail(E.INVAL)
  call.memory.bytes(resultPtr, 4)
  const copy = call.fds.add(source.file, { closeOnExec, minimum })
  if (source.rights !== undefined) limit(call, copy, source.rights)
  call.memory.u32(resultPtr, copy)
  call.process.copies?.duplicated(call, fd, minimum, copy)
  return E.SUCCESS
}

/** EBADF for a file that was not opened for it, as on Linux; ENOTCAPABLE where `fd_fdstat_set_rights` took the right. */
function refused (descriptor: Descriptor, right: bigint): number {
  return (descriptor.file.rights.base & right) === 0n ? E.BADF : E.NOTCAPABLE
}

/** Counts a read of `moved` bytes, as `/proc/<pid>/io` tells it. */
export function countRead (call: Call, moved: number): void {
  const { io } = call.process as KernelProcess
  io.reads++
  io.readBytes += moved
}

export function countWrite (call: Call, moved: number): void {
  const { io } = call.process as KernelProcess
  io.writes++
  io.writtenBytes += moved
}

async function read (call: Call, fd: number, iovsPtr: number, count: number, readPtr: number): Promise<number> {
  const descriptor = call.fds.need(fd)
  if (descriptor.file.kind === 'directory') throw fail(E.ISDIR)
  if ((rightsOf(descriptor).base & RIGHT_FD_READ) === 0n) throw fail(refused(descriptor, RIGHT_FD_READ))
  const { iovecs, total, all } = buffers(call, iovsPtr, count, readPtr)
  const { file } = descriptor
  if (file instanceof Positioned && all > total) {
    let next = 0
    let into = 0
    const read = await inPieces(all, MAX_READ, async (_at, length) => {
      let data = await file.read(call, length)
      const came = data.length
      while (data.length > 0) {
        const iov = iovecs[next] as Iovec
        const part = data.subarray(0, iov.len - into)
        call.memory.bytes(iov.ptr + into, part.length).set(part)
        data = data.subarray(part.length)
        into += part.length
        if (into === iov.len) { next++; into = 0 }
      }
      return came
    })
    countRead(call, read)
    call.memory.u32(readPtr, read)
    return E.SUCCESS
  }
  const data = await file.read(call, total)
  countRead(call, data.length)
  call.memory.u32(readPtr, call.memory.scatter(iovecs, data))
  if (file.kind === 'socket' || file.kind === 'pipe') pieceRead(data)
  if (file instanceof RegularFile) await vfsFor(call.kernel).copies.read(call.fds, file)
  return E.SUCCESS
}

export const ioCalls: CallFamily = {
  fd_read: (call, fd: number, iovsPtr: number, count: number, readPtr: number) => {
    const descriptor = call.fds.get(fd)
    const file = descriptor?.file
    if (descriptor === undefined || !(file instanceof Positioned) || (rightsOf(descriptor).base & RIGHT_FD_READ) === 0n) return read(call, fd, iovsPtr, count, readPtr)
    const { iovecs, total, all } = buffers(call, iovsPtr, count, readPtr)
    const data = all > total ? undefined : file.readNow(total)
    if (data === undefined) return read(call, fd, iovsPtr, count, readPtr)
    countRead(call, data.length)
    call.memory.u32(readPtr, call.memory.scatter(iovecs, data))
    return E.SUCCESS
  },
  fd_write: async (call, fd: number, iovsPtr: number, count: number, writtenPtr: number) => {
    const descriptor = call.fds.need(fd)
    if ((rightsOf(descriptor).base & RIGHT_FD_WRITE) === 0n) throw fail(refused(descriptor, RIGHT_FD_WRITE))
    const { iovecs, total, all } = buffers(call, iovsPtr, count, writtenPtr)
    const { file } = descriptor
    const slice = (from: number, to: number): Uint8Array => gatherAt(call, iovecs, from, to - from)
    let written: number
    if (file.writeFrom !== undefined) written = await file.writeFrom(call, total, slice)
    else if (file instanceof Positioned) written = await inPieces(all, LIMITS.transferBytes, async (at, length) => await file.write(call, slice(at, at + length)))
    else written = await file.write(call, slice(0, total))
    countWrite(call, written)
    call.memory.u32(writtenPtr, written)
    return E.SUCCESS
  },
  fd_close: (call, fd: number) => {
    // A folder the program started with stays open, as under Wasmer.
    if (call.fds.need(fd).preopenName !== undefined) return E.SUCCESS
    const { copies } = call.process
    const closed = copies === undefined ? call.fds.close(fd) : Promise.resolve(copies.closing(fd)).then(async () => { await call.fds.close(fd) })
    return closed === undefined ? E.SUCCESS : closed.then(() => E.SUCCESS)
  },
  // As Wasmer does, and the C library's dup2 relies on: the source stays open, the copy is not close-on-exec.
  fd_renumber: async (call, from: number, to: number) => {
    const source = call.fds.need(from)
    if (from !== to) {
      const replaced = call.fds.set(to, source.file)
      if (source.rights !== undefined) limit(call, to, source.rights)
      await replaced
    }
    return E.SUCCESS
  },
  fd_dup: async (call, fd: number, resultPtr: number) => await duplicate(call, fd, 0, false, resultPtr),
  fd_dup2: async (call, fd: number, minimum: number, closeOnExec: number, resultPtr: number) => await duplicate(call, fd, minimum, closeOnExec !== 0, resultPtr),
  fd_fdflags_get: (call, fd: number, flagsPtr: number) => {
    call.memory.u16(flagsPtr, call.fds.need(fd).closeOnExec ? CLOEXEC : 0)
    return E.SUCCESS
  },
  fd_fdflags_set: (call, fd: number, flags: number) => {
    call.fds.need(fd).closeOnExec = (flags & CLOEXEC) !== 0
    return E.SUCCESS
  },
  fd_fdstat_get: (call, fd: number, statPtr: number) => {
    const descriptor = call.fds.need(fd)
    const rights = rightsOf(descriptor)
    // The C library opens a path from a folder's number with the rights that number passes on, also when the program
    // has put a file of its own there.
    const passed = call.fds.preopens.get(fd)?.file.rights.inheriting ?? 0n
    call.memory.fdstat(statPtr, { filetype: descriptor.file.filetype, flags: descriptor.file.flags, rightsBase: rights.base, rightsInheriting: rights.inheriting | passed })
    return E.SUCCESS
  },
  fd_fdstat_set_flags: (call, fd: number, flags: number) => {
    needRight(call, fd, Rights.FD_FDSTAT_SET_FLAGS)
    const { file } = call.fds.need(fd)
    file.flags = flags & FDSTAT_FLAGS
    asyncChanged(call.kernel, file, fd)
    return E.SUCCESS
  },
  // Rights only ever shrink.
  fd_fdstat_set_rights: (call, fd: number, base: bigint, inheriting: bigint) => {
    const descriptor = call.fds.need(fd)
    const now = rightsOf(descriptor)
    const next = { base: BigInt.asUintN(64, base), inheriting: BigInt.asUintN(64, inheriting) }
    if ((next.base & ~now.base) !== 0n || (next.inheriting & ~now.inheriting) !== 0n) throw fail(E.NOTCAPABLE)
    limit(call, fd, next)
    return E.SUCCESS
  },
  fd_prestat_get: (call, fd: number, statPtr: number) => {
    if (unsigned(fd) === HIDDEN_FOLDERS) call.fds.hideFolders()
    const name = call.fds.preopens.get(fd)?.name
    if (name === undefined) throw fail(E.BADF)
    call.memory.bytes(statPtr, 8).fill(0)
    call.memory.u32(statPtr + 4, new TextEncoder().encode(name).length)
    return E.SUCCESS
  },
  fd_prestat_dir_name: (call, fd: number, namePtr: number, length: number) => {
    const name = call.fds.preopens.get(fd)?.name
    if (name === undefined) throw fail(E.BADF)
    const bytes = new TextEncoder().encode(name)
    if (unsigned(length) < bytes.length) throw fail(E.NAMETOOLONG)
    call.memory.bytes(namePtr, bytes.length).set(bytes)
    return E.SUCCESS
  }
}
