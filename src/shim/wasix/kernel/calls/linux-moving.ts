// Bytes moved between descriptors without passing through the program (copy_file_range, sendfile, splice, tee,
// vmsplice), memory files, syncing, and `lseek` to data and holes, which `fd_seek` has no word for.

import { E } from '../errno.js'
import { PIPE_BUF } from '../waiting/conduit.js'
import { PipeEnd } from '../waiting/pipe.js'
import { live } from '../call.js'
import type { Call, OpenFile } from '../types.js'
import { FDFLAG_APPEND, FDFLAG_NONBLOCK } from '../stream.js'
import { memoryFileFd } from '../vfs/anonymous.js'
import { DirectoryFile } from '../vfs/directory.js'
import { FifoFile } from '../vfs/fifo.js'
import { fail } from '../vfs/errno.js'
import { vfsFor } from '../vfs/index.js'
import { Positioned } from '../vfs/positioned.js'
import { iovecsOf, offsetOf } from './files-args.js'
import { pathAt } from './linux-files.js'
import { fileRoom } from '../jobs/limits.js'
import { alone, lookAt, peekable, takeLooked } from './splice-source.js'
import type { LinuxCalls, LinuxHandler } from './linux.js'

const SPLICE_F_NONBLOCK = 2
const SPLICE_FLAGS = 15
const MFD = { CLOEXEC: 1, ALLOW_SEALING: 2, KNOWN: 1 | 2 | 8 | 16 }
const SEEK_DATA = 3
const SYNC_FILE_RANGE = { WAIT_BEFORE: 1, WAIT_AFTER: 4, KNOWN: 7 }
/** The most moved in one piece; a longer copy is several of them. */
const PIECE = 1 << 20

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const size = (value: bigint): number => Number(BigInt.asUintN(32, value))

/**
 * What of `data` goes into `target` now: of a pipe only what it has room for, counted as Linux counts it, so that a
 * program with one thread drains it and comes back. A broken pipe takes the write, which says so.
 */
function fitting (target: OpenFile, data: Uint8Array): Uint8Array {
  if (!(target instanceof PipeEnd || target instanceof FifoFile)) return data
  return target.readiness().error !== 0 || target.room === 0 ? data : data.subarray(0, target.room)
}

/** Two ends of one pipe: it would be fed with what it holds. */
function samePipe (source: OpenFile, target: OpenFile): boolean {
  if (source instanceof PipeEnd) return target instanceof PipeEnd && source.joins(target)
  return source instanceof FifoFile && target instanceof FifoFile && source.joins(target)
}

/** A regular file, the only thing with offsets to copy between. */
function regular (file: OpenFile): Positioned {
  if (file instanceof DirectoryFile) fail('EISDIR')
  if (!(file instanceof Positioned) || file.kind !== 'file') fail('EINVAL')
  return file
}

/** The offset a `loff_t *` argument names, or the file's own position, and how to say where it got to. */
function cursor (call: Call, file: Positioned, pointerArg: bigint): { at: number, done: (end: number) => Promise<void> } {
  const at = size(pointerArg)
  if (at === 0) return { at: file.tell(), done: async (end) => { await file.seek(BigInt(end), 0) } }
  return { at: offsetOf(BigInt.asIntN(64, call.memory.readU64(at))), done: async (end) => { live(call); call.memory.u64(at, BigInt(end)) } }
}

async function copy (call: Call, from: Positioned, fromOffset: number, to: Positioned, toOffset: number, length: number): Promise<number> {
  let moved = 0
  // RLIMIT_FSIZE cuts the count before anything moves, as it does a write's.
  const most = fileRoom(call, toOffset, length)
  while (moved < most) {
    const data = await from.readAt(fromOffset + moved, Math.min(PIECE, most - moved))
    if (data.length === 0) break
    let written = 0
    while (written < data.length) written += await to.writeAt(toOffset + moved + written, data.subarray(written))
    moved += data.length
    live(call)
  }
  return moved
}

const copyFileRange: LinuxHandler = async (call, fdIn, offIn, fdOut, offOut, length, flags) => {
  const from = call.fds.need(int(fdIn)).file
  const to = call.fds.need(int(fdOut)).file
  if (int(flags) !== 0) return -E.INVAL
  const source = regular(from)
  // An offset that wraps past the end of the unsigned range with the length is told as that, before its sign.
  for (const pointerArg of [offIn, offOut]) {
    const at = size(pointerArg) === 0 ? 0n : BigInt.asIntN(64, call.memory.readU64(size(pointerArg)))
    if (at < 0n && at + BigInt(size(length)) >= 0n) return -E.OVERFLOW
  }
  const target = regular(to)
  if (!source.readable || !target.writable || (target.flags & FDFLAG_APPEND) !== 0) return -E.BADF
  const input = cursor(call, source, offIn)
  const output = cursor(call, target, offOut)
  const wanted = Math.min(size(length), 0x7ffff000)
  if ((await source.stat()).ino === (await target.stat()).ino) {
    if (input.at < output.at + wanted && output.at < input.at + wanted) return -E.INVAL
  }
  const moved = await copy(call, source, input.at, target, output.at, wanted)
  await input.done(input.at + moved)
  await output.done(output.at + moved)
  return moved
}

/** To any writable descriptor, from a file that can be read at an offset. */
const sendfile: LinuxHandler = async (call, fdOut, fdIn, offset, count) => {
  const target = call.fds.need(int(fdOut)).file
  const source = call.fds.need(int(fdIn)).file
  // A socket into a pipe is what `splice` does; it has no offset to give.
  if (size(offset) === 0 && source.kind === 'socket' && target.kind === 'pipe') return await splice(call, fdIn, 0n, fdOut, 0n, count, 0n)
  if (!(source instanceof Positioned) || source.kind !== 'file') return -E.INVAL
  if (!source.readable || (target.rights.base & 64n) === 0n) return -E.BADF
  if ((target.flags & FDFLAG_APPEND) !== 0 && target instanceof Positioned) return -E.INVAL
  const input = cursor(call, source, offset)
  const wanted = Math.min(size(count), 0x7ffff000)
  let moved = 0
  while (moved < wanted) {
    const data = await source.readAt(input.at + moved, Math.min(PIECE, wanted - moved))
    if (data.length === 0) break
    let written: number
    try {
      written = await target.write(call, data)
    } catch (error) {
      if (moved === 0) throw error
      break
    }
    moved += written
    live(call)
    if (written < data.length) break
  }
  await input.done(input.at + moved)
  return moved
}

const splice: LinuxHandler = async (call, fdIn, offIn, fdOut, offOut, length, flagsArg) => {
  // Linux answers for no bytes before it looks at anything else, here and in tee.
  if (size(length) === 0) return 0
  const source = call.fds.need(int(fdIn)).file
  const target = call.fds.need(int(fdOut)).file
  const flags = int(flagsArg)
  if ((flags & ~SPLICE_FLAGS) !== 0) return -E.INVAL
  const fromPipe = source.kind === 'pipe'
  const toPipe = target.kind === 'pipe'
  if (!fromPipe && !toPipe) return -E.INVAL
  if (source.kind === 'directory' || target.kind === 'directory') return -E.INVAL
  if ((fromPipe && size(offIn) !== 0) || (toPipe && size(offOut) !== 0)) return -E.SPIPE
  if ((source.rights.base & 2n) === 0n || (target.rights.base & 64n) === 0n) return -E.BADF
  if (!toPipe && target instanceof Positioned && (target.flags & FDFLAG_APPEND) !== 0) return -E.INVAL
  // Neither a counter nor a set of descriptors takes or gives bytes this way: told now, not after a wait on the pipe.
  if ([source.kind, target.kind].some((kind) => kind === 'event' || kind === 'epoll')) return -E.INVAL
  // The two ends of one pipe: told now, not after a wait on what only this call would write.
  if (source instanceof PipeEnd && target instanceof PipeEnd && source.joins(target)) return -E.INVAL
  if (samePipe(source, target)) return -E.INVAL
  if ((flags & SPLICE_F_NONBLOCK) !== 0) {
    if (fromPipe && !source.readiness().readable) return -E.AGAIN
    if (toPipe && !target.readiness().writable) return -E.AGAIN
  }
  // Room first, so that nothing is taken from the source that the target cannot hold.
  if (toPipe) await call.wait([target], () => target.readiness().writable || target.readiness().error !== 0 ? true : undefined)
  let most = Math.min(size(length), 65_536)
  if (source instanceof Positioned) {
    const input = cursor(call, source, offIn)
    const data = await source.readAt(input.at, most)
    const written = data.length === 0 ? 0 : await target.write(call, fitting(target, data))
    await input.done(input.at + written)
    return written
  }
  const dontWait = (flags & SPLICE_F_NONBLOCK) !== 0
  const output = target instanceof Positioned ? cursor(call, target, offOut) : undefined
  // Cut first, so that nothing is taken from the source that the file may not hold.
  if (output !== undefined) most = fileRoom(call, output.at, most)
  const look = lookAt(source)
  // A source that cannot be looked at gives no more than a pipe with room takes whole.
  if (look === undefined && toPipe) most = Math.min(most, PIPE_BUF)

  const pass = async (data: Uint8Array): Promise<number> => {
    if (data.length === 0) return 0
    // What a source that cannot be looked at gave is gone from it, so it goes in whole.
    if (output === undefined) return await target.write(call, look === undefined ? data : fitting(target, data))
    let written = 0
    try {
      while (written < data.length) written += await (target as Positioned).writeAt(output.at + written, data.subarray(written))
    } catch (error) {
      if (written === 0) throw error
    }
    return written
  }
  const move = async (): Promise<number> => {
    const written = await pass(look === undefined ? await source.read(call, most) : await look(call, most))
    if (look !== undefined) await takeLooked(call, source, written)
    await output?.done(output.at + written)
    return written
  }
  return look === undefined ? await move() : await alone(call, source, fromPipe && dontWait, move)
}

const tee: LinuxHandler = async (call, fdIn, fdOut, length, flagsArg) => {
  if ((int(flagsArg) & ~SPLICE_FLAGS) === 0 && size(length) === 0) return 0
  const source = call.fds.need(int(fdIn)).file
  const target = call.fds.need(int(fdOut)).file
  const flags = int(flagsArg)
  if ((flags & ~SPLICE_FLAGS) !== 0) return -E.INVAL
  if (!peekable(source) || target.kind !== 'pipe' || (target.rights.base & 64n) === 0n) return -E.INVAL
  // The two ends of one pipe: it would be fed with what it holds.
  if (samePipe(source, target)) return -E.INVAL
  if ((flags & SPLICE_F_NONBLOCK) !== 0 && !target.readiness().writable) return -E.AGAIN
  const data = await source.peek(call, Math.min(size(length), 65_536), (flags & SPLICE_F_NONBLOCK) !== 0)
  if (data.length === 0) return 0
  // A full pipe that is not to be waited on answers the write itself.
  if ((target.flags & FDFLAG_NONBLOCK) === 0) await call.wait([target], () => target.readiness().writable || target.readiness().error !== 0 ? true : undefined)
  live(call)
  return await target.write(call, fitting(target, data))
}

const vmsplice: LinuxHandler = async (call, fdArg, iov, count, flagsArg) => {
  const file = call.fds.need(int(fdArg)).file
  if ((int(flagsArg) & ~SPLICE_FLAGS) !== 0) return -E.INVAL
  if (file.kind !== 'pipe') return -E.BADF
  const iovecs = iovecsOf(call.memory, size(iov), size(count))
  const writing = (file.rights.base & 64n) !== 0n
  // Asked not to wait: a pipe that would make the caller wait says so.
  if ((int(flagsArg) & SPLICE_F_NONBLOCK) !== 0 && !file.readiness()[writing ? 'writable' : 'readable']) return -E.AGAIN
  // As on Linux, what the pipe has room for goes in and is counted: a program with one thread drains it and comes back.
  if (writing && (file instanceof PipeEnd || file instanceof FifoFile)) {
    await call.wait([file], () => file.readiness().writable ? true : undefined)
    live(call)
    return await file.write(call, fitting(file, call.memory.gather(iovecs)))
  }
  if (writing) return await file.write(call, call.memory.gather(iovecs))
  const data = await file.read(call, iovecs.reduce((sum, one) => sum + one.len, 0))
  live(call)
  return call.memory.scatter(iovecs, data)
}

const memfdCreate: LinuxHandler = (call, namePtr, flagsArg) => {
  const flags = int(flagsArg)
  if ((flags & ~MFD.KNOWN) !== 0) return -E.INVAL
  if (pathAt(call, namePtr).length > 249) return -E.INVAL
  const file = memoryFileFd(vfsFor(call.kernel), (flags & MFD.ALLOW_SEALING) !== 0)
  return call.fds.add(file, { closeOnExec: (flags & MFD.CLOEXEC) !== 0 })
}

async function syncFile (file: OpenFile): Promise<void> {
  if (file instanceof Positioned) await file.syncStored()
}

/** `sync` and `syncfs`: what this family has open is written through; the rest of the computer is not ours. */
async function syncAll (call: Call): Promise<number> {
  const files = new Set<OpenFile>()
  for (const process of call.kernel.processes.values()) for (const [, entry] of process.fds.entries()) files.add(entry.file)
  // A device holds nothing to write, and one failure does not answer before the others are written.
  const done = await Promise.allSettled([...files].filter((file) => file.kind !== 'device').map(syncFile))
  const failed = done.find((one) => one.status === 'rejected')
  if (failed !== undefined) throw failed.reason
  return 0
}

/**
 * Waits for the disk only where the caller asks to wait. Without that Linux starts to write what was written, or does nothing
 * at all: what a program wrote is with the computer already. RocksDB asks with no flag of every file it makes, to learn whether the call is there.
 */
const syncFileRange: LinuxHandler = async (call, fd, offset, length, flags) => {
  const file = call.fds.need(int(fd)).file
  if ((int(flags) & ~SYNC_FILE_RANGE.KNOWN) !== 0) return -E.INVAL
  if (file.kind !== 'file' && file.kind !== 'directory') return -E.SPIPE
  if (BigInt.asIntN(64, offset) < 0n || BigInt.asIntN(64, length) < 0n) return -E.INVAL
  if ((int(flags) & (SYNC_FILE_RANGE.WAIT_BEFORE | SYNC_FILE_RANGE.WAIT_AFTER)) !== 0) await syncFile(file)
  return 0
}

const readahead: LinuxHandler = (call, fd) => {
  const file = call.fds.need(int(fd)).file
  if ((file.rights.base & 2n) === 0n) return -E.BADF
  return file instanceof Positioned && file.kind === 'file' ? 0 : -E.INVAL
}

/** A file here has no holes: all of it is data, and one hole begins at its end. */
const seekData: LinuxHandler = async (call, fd, offsetArg, result, whence) => {
  const file = call.fds.need(int(fd)).file
  if (!(file instanceof Positioned)) return file instanceof DirectoryFile ? -E.INVAL : -E.SPIPE
  const offset = BigInt.asIntN(64, offsetArg)
  const end = BigInt(await file.size())
  if (offset < 0n || offset >= end) return -E.NXIO
  const found = int(whence) === SEEK_DATA ? offset : end
  live(call)
  call.memory.u64(size(result), BigInt(await file.seek(found, 0)))
  return 0
}

export const linuxMoving: LinuxCalls = {
  62: seekData,
  71: sendfile,
  75: vmsplice,
  76: splice,
  77: tee,
  81: async (call) => await syncAll(call),
  84: syncFileRange,
  213: readahead,
  267: async (call, fd) => {
    call.fds.need(int(fd))
    return await syncAll(call)
  },
  279: memfdCreate,
  285: copyFileRange
}
