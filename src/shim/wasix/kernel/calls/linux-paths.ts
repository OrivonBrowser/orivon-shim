// Opening and naming beyond WASI, by Linux's numbers: fchdir, `openat` with O_PATH and O_TMPFILE, `mknodat`, and what
// only root may do, which an ordinary user is refused.

import type { KernelProcess } from '../process.js'
import { E } from '../errno.js'
import { takeMode, willCreate } from '../meta/create.js'
import { needWrite } from '../meta/permission.js'
import { isPickedPath } from '../picked/place.js'
import { live } from '../call.js'
import { discardFile } from '../descriptors.js'
import type { Call } from '../types.js'
import { openUnnamed } from '../vfs/anonymous.js'
import { barred } from '../vfs/barred.js'
import { makeFifo } from '../vfs/names.js'
import { openPath } from '../vfs/open.js'
import { fail, isErrno } from '../vfs/errno.js'
import { Filetypes } from '../vfs/filestat.js'
import { vfsFor } from '../vfs/index.js'
import { noteOrigin } from '../vfs/made/opened.js'
import { PathDirectory, PathFile } from '../vfs/path-file.js'
import { originAt } from '../vfs/started-from.js'
import { Positioned } from '../vfs/positioned.js'
import { baseOf, offsetOf } from './files-args.js'
import { wholeSize } from './files-fd.js'
import { from, pathAt } from './linux-files.js'
import type { LinuxCalls, LinuxHandler } from './linux.js'
import { bytesOfText } from '../../../fs/name-bytes.js'
import { typeBits, typesAsked } from '../meta/statbuf.js'

/** The bits of the C library's `fcntl.h` that `openat` here reads. */
const O = { CREAT: 0x1000, DIRECTORY: 0x2000, EXCL: 0x4000, PATH: 0x10000, TMPFILE: 0x20000, NOFOLLOW: 0x01000000, RDONLY: 0x04000000, WRONLY: 0x10000000, CLOEXEC: 0x40000000, FDFLAGS: 0xfff }
/** preview1's rights of a file opened to read, and to write. */
const READ_RIGHTS = 0x200026n
const WRITE_RIGHTS = 0x1fffffffn & ~0x2n

const int = (value: bigint): number => Number(BigInt.asIntN(32, value))
const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))

const fchdir: LinuxHandler = async (call, fd, buf, size) => {
  const path = baseOf(call, int(fd))
  const bytes = bytesOfText(`${path}\0`)
  if (bytes.length > pointer(size)) return -E.RANGE
  await vfsFor(call.kernel).stat('/', path, true, call)
  live(call)
  call.memory.bytes(pointer(buf), bytes.length).set(bytes)
  ;(call.process as KernelProcess).cwd = path
  ;(call.process as KernelProcess).cwdRemoved = undefined
  return 0
}

/** The library says where to write that the working folder was renamed. */
const tellOfMoves: LinuxHandler = (call, at) => {
  ;(call.process as KernelProcess).cwdMoved = pointer(at)
  return 0
}

async function openPathOnly (call: Call, base: string, path: string, flags: number): Promise<number> {
  const vfs = vfsFor(call.kernel)
  const follow = (flags & O.NOFOLLOW) === 0
  // The look first: it may be what finds that a name there is a link another program made, which the way to it then follows.
  const stat = await vfs.stat(base, path, follow, call)
  const found = await vfs.resolve(base, path, follow, call)
  const directory = stat.filetype === Filetypes.DIRECTORY
  if ((flags & O.DIRECTORY) !== 0 && !directory) return -E.NOTDIR
  const file = directory
    ? new PathDirectory(found.path, 0, vfs.directories, async (now) => await vfs.stat('/', now, true, call))
    : new PathFile(stat.filetype, async (by) => await vfs.stat('/', found.path, false, by),
      stat.filetype === Filetypes.SYMBOLIC_LINK ? async (by) => await vfs.readlink('/', found.path, by) : undefined)
  if (!directory) noteOrigin(file, originAt(vfs, found.path, found.place))
  return call.fds.add(file, { closeOnExec: (flags & O.CLOEXEC) !== 0 })
}

/** Only for O_PATH and O_TMPFILE: every other `open` is WASI's `path_open`. */
const openat: LinuxHandler = async (call, dirfd, pathPtr, flagsArg) => {
  const flags = int(flagsArg)
  const path = pathAt(call, pathPtr)
  if (path === '') return -E.NOENT
  const base = from(call, dirfd, path)
  if ((flags & O.PATH) !== 0) return await openPathOnly(call, base, path, flags)
  if ((flags & O.DIRECTORY) === 0 || (flags & O.WRONLY) === 0 || (flags & O.CREAT) !== 0) return -E.INVAL
  const vfs = vfsFor(call.kernel)
  const folder = await vfs.resolve(base, path, true, call)
  const rights = WRITE_RIGHTS | ((flags & O.RDONLY) !== 0 ? READ_RIGHTS : 0n)
  const file = await openUnnamed(vfs, call, folder.path, rights, flags & O.FDFLAGS, (flags & O.EXCL) !== 0)
  return call.fds.add(file, { closeOnExec: (flags & O.CLOEXEC) !== 0 })
}

/** A FIFO or a plain file; a device node is root's to make. */
const mknodat: LinuxHandler = async (call, dirfd, pathPtr, modeArg, _dev, types) => {
  const S_IF = typeBits(typesAsked(call.process, types))
  const kind = int(modeArg) & S_IF.MASK
  if (kind === S_IF.CHR || kind === S_IF.BLK || kind === S_IF.SOCK || kind === S_IF.DIR) return -E.PERM
  if (kind !== 0 && kind !== S_IF.REG && kind !== S_IF.FIFO) return -E.INVAL
  const path = pathAt(call, pathPtr)
  if (path === '') return -E.NOENT
  const vfs = vfsFor(call.kernel)
  const base = from(call, dirfd, path)
  const found = await vfs.resolve(base, path, false, call)
  try {
    await vfs.stat(base, path, false, call, true)
    return -E.EXIST
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) throw error
  }
  if (found.trailingSlash) return -E.NOENT
  if (found.place.kind !== 'files' && found.place.kind !== 'memory') return -E.ACCES
  // The folder it goes into is there.
  const folder = found.path.slice(0, found.path.lastIndexOf('/')) || '/'
  if ((await vfs.stat('/', folder, true, call)).filetype !== Filetypes.DIRECTORY) fail('ENOTDIR')
  await needWrite((at) => vfs.memory(at), found.path)
  if (kind === S_IF.FIFO && found.place.kind === 'files' && isPickedPath(found.place.key)) return -E.PERM
  // A FIFO is the family's and no file of the site's, and still a name in its folder.
  if (kind === S_IF.FIFO && found.place.kind === 'files' && await barred(vfs)) return -E.ACCES
  willCreate(call.thread, int(modeArg))
  if (kind === S_IF.FIFO) {
    makeFifo(vfs, found)
    const fifo = vfs.fifos.at(found.place)
    if (fifo !== undefined) fifo.mode = takeMode(call, 0o666)
  } else {
    const file = await openPath(vfs, call, { base: '/', path: found.path, follow: false, oflags: 1 | 4, rights: WRITE_RIGHTS, fdflags: 0, silent: true })
    await discardFile(file)
  }
  return 0
}

/** `truncate`: nothing is opened, as a watch sees it, and what is no file is refused at once, a FIFO nobody reads too. */
const truncate: LinuxHandler = async (call, pathPtr, length) => {
  if (BigInt.asIntN(64, length) < 0n) return -E.INVAL
  const path = pathAt(call, pathPtr)
  if (path === '') return -E.NOENT
  const vfs = vfsFor(call.kernel)
  const { cwd } = call.process
  const { filetype } = await vfs.stat(cwd, path, true, call)
  if (filetype === Filetypes.DIRECTORY) return -E.ISDIR
  if (filetype !== Filetypes.REGULAR_FILE) return -E.INVAL
  const file = await openPath(vfs, call, { base: cwd, path, follow: true, oflags: 0, rights: WRITE_RIGHTS, fdflags: 0, silent: true })
  try {
    if (!(file instanceof Positioned)) return -E.INVAL
    const size = offsetOf(length)
    wholeSize(call, size)
    await file.setSize(size)
  } finally {
    await discardFile(file)
  }
  return 0
}

/** Refused to an ordinary user before anything is looked at. */
const rootOnly: LinuxHandler = () => -E.PERM

/** The kind of quota is looked at first: there are three, and Linux answers EINVAL for another before any permission. */
const quotactl: LinuxHandler = (_call, command) => ((int(command) & 0xff) >= 3 ? -E.INVAL : -E.PERM)

/** `chroot`, `mount` and `umount` look the path up first, so a missing one is told as that. */
const afterLookup = (pathArgument: 0 | 1, flagsAllowed?: number): LinuxHandler => async (call, a, b) => {
  if (flagsAllowed !== undefined && (int(b) & ~flagsAllowed) !== 0) return -E.INVAL
  const path = pathAt(call, pathArgument === 0 ? a : b)
  const stat = await vfsFor(call.kernel).stat(call.process.cwd, path, true, call)
  if (flagsAllowed === undefined && stat.filetype !== Filetypes.DIRECTORY) return -E.NOTDIR
  return -E.PERM
}

/** No file system here has handles to give, as one that cannot be exported. */
const nameToHandle: LinuxHandler = async (call, dirfd, pathPtr) => {
  const path = pathAt(call, pathPtr)
  await vfsFor(call.kernel).stat(from(call, dirfd, path), path, false, call)
  return -E.NOTSUP
}

const openByHandle: LinuxHandler = (call, _mount, handle) => {
  const bytes = call.memory.readU32(pointer(handle))
  return bytes === 0 || bytes > 128 ? -E.INVAL : -E.PERM
}

export const linuxPaths: LinuxCalls = {
  33: mknodat,
  39: afterLookup(0, 15),
  40: afterLookup(1),
  41: rootOnly,
  45: truncate,
  50: fchdir,
  10180: tellOfMoves,
  51: afterLookup(0),
  56: openat,
  60: quotactl,
  89: rootOnly,
  224: rootOnly,
  225: rootOnly,
  264: nameToHandle,
  265: openByHandle
}
