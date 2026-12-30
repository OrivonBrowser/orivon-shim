// The calls on an open file that have a position, a size, times or names to list. Reading and writing at the position,
// and the descriptors themselves, are io.ts.

import { IN } from '../events/masks.js'
import { keepSiteTimes } from '../meta/record.js'
import { flushRecords } from '../../../fs/records.js'
import { E } from '../errno.js'
import { fileRoom } from '../jobs/limits.js'
import { inodeFor } from '../../../wasi/fds.js'
import { Filetype, encodeDirent, unsigned } from '../../../wasi/memory.js'
import type { Call, CallFamily } from '../types.js'
import { copiesAround } from '../shared/copies.js'
import { DirectoryFile, type ListingEntry } from '../vfs/directory.js'
import { fail, isErrno } from '../vfs/errno.js'
import { RegularFile } from '../vfs/file.js'
import { writeFilestat } from '../vfs/filestat.js'
import { vfsFor } from '../vfs/index.js'
import { PathDirectory } from '../vfs/path-file.js'
import { MemoryFile } from '../vfs/memory.js'
import { timesOf } from '../vfs/nodes.js'
import { Positioned, Right } from '../vfs/positioned.js'
import { Rights } from '../../../wasi/preview1/flags.js'
import { timesAsked, type Vfs } from '../vfs/vfs.js'
import { devicesOwn, fileOf, iovecsOf, needRight, offsetOf } from './files-args.js'
import { countRead, countWrite } from './io.js'
import { bytesOfText } from '../../../fs/name-bytes.js'

const SUCCESS = 0
const MAX_ADVICE = 5
const DIRENT_BYTES = 24

/** A file with a position and a size: a pipe, a socket or the terminal has neither. */
function positioned (call: Call, fd: number): Positioned {
  const file = fileOf(call, fd)
  if (file instanceof Positioned) return file
  if (file.pathOnly === true) fail('EBADF')
  return fail(file instanceof DirectoryFile ? 'EISDIR' : 'ESPIPE')
}

async function seek (call: Call, fd: number, offset: bigint, whence: number): Promise<number> {
  const file = fileOf(call, fd)
  if (file instanceof Positioned) return await file.seek(offset, whence)
  if (file.pathOnly === true) fail('EBADF')
  if (!(file instanceof DirectoryFile)) fail('ESPIPE')
  // A folder has a position and no end.
  if (whence !== 0 && whence !== 1) fail('EINVAL')
  file.position = offsetOf((whence === 0 ? 0n : BigInt(file.position)) + offset)
  return file.position
}

async function sync (call: Call, fd: number): Promise<number> {
  const file = fileOf(call, fd)
  await flushRecords()
  if (file instanceof Positioned) await file.syncStored()
  else if (!(file instanceof DirectoryFile)) fail('EINVAL')
  return SUCCESS
}

/** An entry's number and kind, or undefined when it has gone since the folder was listed. */
async function describe (vfs: Vfs, call: Call, entry: ListingEntry): Promise<{ ino: bigint, filetype: number } | undefined> {
  if (entry.stored !== undefined && entry.filetype !== undefined) return { ino: vfs.nodes.inoOf(entry.stored), filetype: entry.filetype }
  try {
    const { ino, filetype } = await vfs.stat('/', entry.path, false, call)
    return { ino, filetype: entry.filetype ?? filetype }
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return undefined
    // What the broker will not describe (a link of the host system that leads out) is listed without its kind.
    if (!isErrno(error, 'EACCES') && !isErrno(error, 'EPERM') && !isErrno(error, 'ELOOP')) throw error
    // A folder that may be read and not searched still tells what kind each name is, as Linux does.
    return { ino: inodeFor(entry.path), filetype: entry.filetype ?? (isErrno(error, 'EACCES') ? await vfs.listedKind(entry.path) : Filetype.UNKNOWN) }
  }
}

/** The sysroot's `DT_FIFO`, which preview1 numbers as a stream socket; a socket is listed as a datagram one. */
const DT_FIFO = 6
const LISTED_SOCKET = 5

const listedType = (filetype: number): number => filetype === 0 ? DT_FIFO : filetype === DT_FIFO ? LISTED_SOCKET : filetype

async function readDirectory (call: Call, fd: number, bufPtr: number, bufLen: number, cookie: bigint, usedPtr: number): Promise<number> {
  needRight(call, fd, Rights.FD_READDIR)
  const directory = fileOf(call, fd)
  if (!(directory instanceof DirectoryFile)) fail('ENOTDIR')
  if (directory instanceof PathDirectory) fail('EBADF')
  const vfs = vfsFor(call.kernel)
  if (cookie === 0n || directory.listing === undefined) {
    // One that was removed holds nothing, not even its own two names.
    directory.listing = directory.path === undefined ? [] : await vfs.list(directory.path, call)
    vfs.events.used(directory, IN.ACCESS)
  }
  const listing = directory.listing
  const room = unsigned(bufLen)
  call.memory.bytes(bufPtr, room)
  let used = 0
  let index = offsetOf(cookie)
  while (used < room && index < listing.length) {
    // As many as would fill what is left, looked at together.
    const batch: ListingEntry[] = []
    for (let size = 0; index + batch.length < listing.length && size < room - used;) {
      const entry = listing[index + batch.length] as ListingEntry
      batch.push(entry)
      size += DIRENT_BYTES + bytesOfText(entry.name).length
    }
    const found = await Promise.all(batch.map(async (entry) => await describe(vfs, call, entry)))
    for (const [at, entry] of batch.entries()) {
      const info = found[at]
      if (info === undefined) continue
      // A FIFO has no type in preview1, and `stat` reads the unknown one as a FIFO; `d_type` has a number for it.
      const bytes = encodeDirent(BigInt(index + at + 1), info.ino, bytesOfText(entry.name), listedType(info.filetype))
      // The last entry is cut at the end of the buffer: a full buffer is how the program knows to ask again.
      const part = bytes.subarray(0, room - used)
      call.memory.bytes(unsigned(bufPtr) + used, part.length).set(part)
      used += part.length
      if (used === room) break
    }
    index += batch.length
  }
  call.memory.u32(usedPtr, used)
  return SUCCESS
}

/** A size past RLIMIT_FSIZE is refused whole, not cut short. */
export function wholeSize (call: Call, size: number): void {
  if (fileRoom(call, 0, size) < size) fileRoom(call, size, 1)
}

export const fileDescriptorCalls: CallFamily = {
  async fd_filestat_get (call: Call, fd: number, ptr: number) {
    needRight(call, fd, Rights.FD_FILESTAT_GET)
    const file = fileOf(call, fd)
    const stat = await file.stat(call)
    writeFilestat(call.memory, ptr, stat)
    if (file instanceof RegularFile) await vfsFor(call.kernel).copies.asked(call.fds, file, Number(stat.size))
    return SUCCESS
  },
  async fd_filestat_set_size (call: Call, fd: number, size: bigint) {
    needRight(call, fd, Rights.FD_FILESTAT_SET_SIZE)
    const file = fileOf(call, fd)
    // As Linux: a folder, or a file not opened for writing, is no descriptor to change the size of.
    if (!(file instanceof Positioned) || !file.writable) fail('EINVAL')
    wholeSize(call, offsetOf(size))
    await file.setSize(offsetOf(size))
    return SUCCESS
  },
  async fd_filestat_set_times (call: Call, fd: number, atim: bigint, mtim: bigint, flags: number) {
    needRight(call, fd, Rights.FD_FILESTAT_SET_TIMES)
    const file = fileOf(call, fd)
    const set = { atim: BigInt.asUintN(64, atim), mtim: BigInt.asUintN(64, mtim), flags }
    if (file instanceof RegularFile) {
      const stat = await file.current()
      const asked = timesAsked(timesOf(file.node, stat), set)
      const { key } = file.node
      if (key === undefined) file.node.set = { ...asked, size: stat.size, hostMtimeMs: stat.mtimeMs }
      // 1 and 2 set atime (to a value, or now), 4 and 8 mtime.
      else await keepSiteTimes(key, stat, (flags & 3) !== 0 ? asked.atimNs : undefined, (flags & 12) !== 0 ? asked.mtimNs : undefined, asked.ctimNs)
      vfsFor(call.kernel).events.used(file, IN.ATTRIB)
    } else if (file instanceof MemoryFile) {
      file.node.times = timesAsked(file.node.times, set)
      vfsFor(call.kernel).events.used(file, IN.ATTRIB)
    } else if (file instanceof DirectoryFile) {
      await vfsFor(call.kernel).setTimes('/', file.base(), true, set, call)
    } else if (file.kind !== 'device' && file.kind !== 'terminal') {
      fail('EINVAL')
    }
    return SUCCESS
  },
  async fd_seek (call: Call, fd: number, offset: bigint, whence: number, ptr: number) {
    if (fileOf(call, fd).seeksNowhere === true) {
      call.memory.u64(ptr, 0n)
      return SUCCESS
    }
    needRight(call, fd, Rights.FD_SEEK)
    call.memory.u64(ptr, BigInt(await seek(call, fd, offset, whence)))
    return SUCCESS
  },
  fd_tell (call: Call, fd: number, ptr: number) {
    needRight(call, fd, Rights.FD_TELL)
    const file = fileOf(call, fd)
    if (file instanceof Positioned) call.memory.u64(ptr, BigInt(file.tell()))
    else if (file instanceof DirectoryFile) call.memory.u64(ptr, BigInt(file.position))
    else fail('ESPIPE')
    return SUCCESS
  },
  async fd_pread (call: Call, fd: number, iovsPtr: number, iovsLen: number, offset: bigint, nreadPtr: number) {
    needRight(call, fd, Rights.FD_READ)
    needRight(call, fd, Rights.FD_SEEK)
    const file = positioned(call, fd)
    // Wasmer refuses this one with EACCES, which is what a C library's `mmap` of a write-only file answers with.
    if (!file.readable) fail('EACCES')
    const iovecs = iovecsOf(call.memory, iovsPtr, iovsLen)
    const { copies } = call.process
    await copies?.reading(fd)
    const at = devicesOwn(file, offset)
    const data = await file.readAt(at, iovecs.reduce((sum, iov) => sum + iov.len, 0))
    countRead(call, data.length)
    call.memory.u32(nreadPtr, call.memory.scatter(iovecs, data))
    copies?.read(call.thread, fd, at, iovecs, data)
    if (file instanceof RegularFile) await vfsFor(call.kernel).copies.read(call.fds, file)
    return SUCCESS
  },
  async fd_pwrite (call: Call, fd: number, iovsPtr: number, iovsLen: number, offset: bigint, nwrittenPtr: number) {
    needRight(call, fd, Rights.FD_WRITE)
    needRight(call, fd, Rights.FD_SEEK)
    const iovecs = iovecsOf(call.memory, iovsPtr, iovsLen)
    copiesAround(call.process)?.writing(call.thread, fd, iovecs)
    const file = positioned(call, fd)
    const data = call.memory.gather(iovecs)
    const at = devicesOwn(file, offset)
    const written = await file.writeAt(at, data.subarray(0, fileRoom(call, at, data.length)))
    countWrite(call, written)
    call.memory.u32(nwrittenPtr, written)
    return SUCCESS
  },
  async fd_sync (call: Call, fd: number) {
    needRight(call, fd, Rights.FD_SYNC)
    return await sync(call, fd)
  },
  async fd_datasync (call: Call, fd: number) {
    needRight(call, fd, Rights.FD_DATASYNC)
    return await sync(call, fd)
  },
  async fd_allocate (call: Call, fd: number, offset: bigint, len: bigint) {
    needRight(call, fd, Rights.FD_ALLOCATE)
    const file = fileOf(call, fd)
    // As Linux's fallocate: a pipe's writing end has no position, a socket no space.
    if (file.kind === 'socket') return E.NODEV
    if (!(file instanceof Positioned)) fail(file.kind === 'pipe' && (file.rights.base & Right.FD_WRITE) !== 0n ? 'ESPIPE' : 'EBADF')
    if (!file.writable) fail('EACCES')
    if (len <= 0n) fail('EINVAL')
    const end = offsetOf(offsetOf(offset) === 0 ? len : offset + len)
    if (end > await file.size()) {
      wholeSize(call, end)
      // A regular file is grown, never set to a length: another may have written past `end` since its size was asked.
      if (file instanceof RegularFile) await file.grow(end)
      else await file.setSize(end)
    }
    return SUCCESS
  },
  fd_advise (call: Call, fd: number, offset: bigint, len: bigint, advice: number) {
    needRight(call, fd, Rights.FD_ADVISE)
    const file = fileOf(call, fd)
    if (!(file instanceof Positioned) && !(file instanceof DirectoryFile)) fail('ESPIPE')
    if (advice < 0 || advice > MAX_ADVICE || offset < 0n || len < 0n) fail('EINVAL')
    return SUCCESS
  },
  fd_readdir: readDirectory
}
