// Reading and writing any open file, and the descriptors themselves: copies, flags, close-on-exec, closing.

import { type Iovec, unsigned } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import { LIMITS } from '../limits.js'
import { RIGHT_FD_READ, RIGHT_FD_WRITE } from '../stream.js'
import type { Call, CallFamily, Descriptor } from '../types.js'

const FDSTAT_FLAGS = 0x1f
const CLOEXEC = 1

function rightsOf (descriptor: Descriptor): { readonly base: bigint, readonly inheriting: bigint } {
  return descriptor.rights ?? descriptor.file.rights
}

/** The buffers a read or a write names, with their total, and the pointers checked before anything is done. */
function buffers (call: Call, iovsPtr: number, count: number, sizePtr: number): { iovecs: Iovec[], total: number } {
  if (unsigned(count) > LIMITS.iovecs) throw fail(E.INVAL)
  const iovecs = call.memory.iovecs(iovsPtr, count)
  let total = 0
  for (const iov of iovecs) {
    call.memory.bytes(iov.ptr, iov.len)
    total += iov.len
  }
  call.memory.bytes(sizePtr, 4)
  return { iovecs, total: Math.min(total, LIMITS.transferBytes) }
}

/** Bytes `from` to `to` of what `iovecs` name, read as the memory is now. */
function gatherRange (call: Call, iovecs: readonly Iovec[], from: number, to: number): Uint8Array {
  const out = new Uint8Array(to - from)
  let start = 0
  for (const iov of iovecs) {
    const first = Math.max(from, start)
    const last = Math.min(to, start + iov.len)
    if (last > first) out.set(call.memory.bytes(iov.ptr + (first - start), last - first), first - from)
    start += iov.len
  }
  return out
}

/** The first `length` bytes' worth of `iovecs`. */
function firstBytes (iovecs: readonly Iovec[], length: number): Iovec[] {
  const out: Iovec[] = []
  let left = length
  for (const iov of iovecs) {
    if (left <= 0) break
    out.push({ ptr: iov.ptr, len: Math.min(iov.len, left) })
    left -= iov.len
  }
  return out
}

async function duplicate (call: Call, fd: number, minimum: number, closeOnExec: boolean, resultPtr: number): Promise<number> {
  const source = call.fds.need(fd)
  if (unsigned(minimum) >= LIMITS.descriptors) throw fail(E.INVAL)
  call.memory.bytes(resultPtr, 4)
  const copy = call.fds.add(source.file, { closeOnExec, minimum })
  if (source.rights !== undefined) call.fds.need(copy).rights = source.rights
  call.memory.u32(resultPtr, copy)
  return E.SUCCESS
}

export const ioCalls: CallFamily = {
  fd_read: async (call, fd: number, iovsPtr: number, count: number, readPtr: number) => {
    const descriptor = call.fds.need(fd)
    if (descriptor.file.kind === 'directory') throw fail(E.ISDIR)
    if ((rightsOf(descriptor).base & RIGHT_FD_READ) === 0n) throw fail(E.ACCES)
    const { iovecs, total } = buffers(call, iovsPtr, count, readPtr)
    const data = await descriptor.file.read(call, total)
    call.memory.u32(readPtr, call.memory.scatter(iovecs, data))
    return E.SUCCESS
  },
  fd_write: async (call, fd: number, iovsPtr: number, count: number, writtenPtr: number) => {
    const descriptor = call.fds.need(fd)
    if ((rightsOf(descriptor).base & RIGHT_FD_WRITE) === 0n) throw fail(E.ACCES)
    const { iovecs, total } = buffers(call, iovsPtr, count, writtenPtr)
    const { file } = descriptor
    const named = firstBytes(iovecs, total)
    const written = file.writeFrom === undefined
      ? await file.write(call, call.memory.gather(named))
      : await file.writeFrom(call, total, (from, to) => gatherRange(call, named, from, to))
    call.memory.u32(writtenPtr, written)
    return E.SUCCESS
  },
  fd_close: async (call, fd: number) => {
    // A folder the program started with stays open, as under Wasmer.
    if (call.fds.need(fd).preopenName !== undefined) return E.SUCCESS
    await call.fds.close(fd)
    return E.SUCCESS
  },
  // As Wasmer does, and the C library's dup2 relies on: the source stays open, the copy is not close-on-exec.
  fd_renumber: async (call, from: number, to: number) => {
    const source = call.fds.need(from)
    if (from !== to) {
      const replaced = call.fds.set(to, source.file)
      if (source.rights !== undefined) call.fds.need(to).rights = source.rights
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
    call.fds.need(fd).file.flags = flags & FDSTAT_FLAGS
    return E.SUCCESS
  },
  // Rights only ever shrink.
  fd_fdstat_set_rights: (call, fd: number, base: bigint, inheriting: bigint) => {
    const descriptor = call.fds.need(fd)
    const now = rightsOf(descriptor)
    const next = { base: BigInt.asUintN(64, base), inheriting: BigInt.asUintN(64, inheriting) }
    if ((next.base & ~now.base) !== 0n || (next.inheriting & ~now.inheriting) !== 0n) throw fail(E.NOTCAPABLE)
    descriptor.rights = next
    return E.SUCCESS
  },
  fd_prestat_get: (call, fd: number, statPtr: number) => {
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
