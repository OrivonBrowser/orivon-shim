// The calls that take a path, each from the folder a descriptor is, and the working folder.

import type { KernelProcess } from '../process.js'
import { unsigned } from '../../../wasi/memory.js'
import { live } from '../call.js'
import { allows, MAY } from '../meta/access.js'
import { takeMode } from '../meta/create.js'
import type { Call, CallFamily, OpenFile } from '../types.js'
import { fail } from '../vfs/errno.js'
import { Filetypes, writeFilestat } from '../vfs/filestat.js'
import { vfsFor } from '../vfs/index.js'
import { makeDirectory, makeHardLink, makeSymlink, removeDirectory, renamePath, unlinkFile } from '../vfs/names.js'
import { openPath, openShipped } from '../vfs/open.js'
import { linkUnnamed } from '../vfs/anonymous.js'
import { PathFile } from '../vfs/path-file.js'
import { baseOf, readPath, writeText } from './files-args.js'
import { bytesOfText } from '../../../fs/name-bytes.js'

const SUCCESS = 0
/** `LOOKUPFLAGS_SYMLINK_FOLLOW` and `FDFLAGSEXT_CLOEXEC`. */
const FOLLOW = 1
const CLOSE_ON_EXEC = 1


function open (call: Call, dirFd: number, lookup: number, pathPtr: number, pathLen: number, oflags: number,
  rights: bigint, fdflags: number, extended: number, fdPtr: number): number | Promise<number> {
  const path = readPath(call.memory, pathPtr, pathLen)
  const request = { base: baseOf(call, dirFd), path, follow: (lookup & FOLLOW) !== 0, oflags, rights, fdflags }
  const vfs = vfsFor(call.kernel)
  const opened = (file: OpenFile): number => {
    call.memory.u32(fdPtr, call.fds.add(file, { closeOnExec: (extended & CLOSE_ON_EXEC) !== 0 }))
    return SUCCESS
  }
  const shipped = openShipped(vfs, call, request)
  return shipped === undefined ? openPath(vfs, call, request).then(opened).finally(() => { vfs.learn(path) }) : opened(shipped)
}

export const filePathCalls: CallFamily = {
  path_open (call: Call, fd: number, lookup: number, path: number, pathLen: number, oflags: number,
    rights: bigint, _inheriting: bigint, fdflags: number, fdPtr: number) {
    return open(call, fd, lookup, path, pathLen, oflags, rights, fdflags, 0, fdPtr)
  },
  path_open2 (call: Call, fd: number, lookup: number, path: number, pathLen: number, oflags: number,
    rights: bigint, _inheriting: bigint, fdflags: number, extended: number, fdPtr: number) {
    return open(call, fd, lookup, path, pathLen, oflags, rights, fdflags, extended, fdPtr)
  },
  async path_filestat_get (call: Call, fd: number, lookup: number, path: number, pathLen: number, bufPtr: number) {
    const text = readPath(call.memory, path, pathLen)
    const stat = await vfsFor(call.kernel).stat(baseOf(call, fd), text, (lookup & FOLLOW) !== 0, call)
    writeFilestat(call.memory, bufPtr, stat)
    return SUCCESS
  },
  async path_filestat_set_times (call: Call, fd: number, lookup: number, path: number, pathLen: number,
    atim: bigint, mtim: bigint, flags: number) {
    const set = { atim: BigInt.asUintN(64, atim), mtim: BigInt.asUintN(64, mtim), flags }
    await vfsFor(call.kernel).setTimes(baseOf(call, fd), readPath(call.memory, path, pathLen), (lookup & FOLLOW) !== 0, set, call)
    return SUCCESS
  },
  async path_create_directory (call: Call, fd: number, path: number, pathLen: number) {
    const asked = readPath(call.memory, path, pathLen)
    await makeDirectory(vfsFor(call.kernel), call, baseOf(call, fd), asked, takeMode(call, 0o777))
    return SUCCESS
  },
  async path_remove_directory (call: Call, fd: number, path: number, pathLen: number) {
    await removeDirectory(vfsFor(call.kernel), call, baseOf(call, fd), readPath(call.memory, path, pathLen))
    return SUCCESS
  },
  async path_unlink_file (call: Call, fd: number, path: number, pathLen: number) {
    await unlinkFile(vfsFor(call.kernel), call, baseOf(call, fd), readPath(call.memory, path, pathLen))
    return SUCCESS
  },
  async path_rename (call: Call, oldFd: number, oldPath: number, oldLen: number, newFd: number, newPath: number, newLen: number) {
    await renamePath(vfsFor(call.kernel), call,
      baseOf(call, oldFd), readPath(call.memory, oldPath, oldLen),
      baseOf(call, newFd), readPath(call.memory, newPath, newLen))
    return SUCCESS
  },
  async path_link (call: Call, oldFd: number, lookup: number, oldPath: number, oldLen: number,
    newFd: number, newPath: number, newLen: number) {
    const vfs = vfsFor(call.kernel)
    const follow = (lookup & FOLLOW) !== 0
    const fromBase = baseOf(call, oldFd)
    const from = readPath(call.memory, oldPath, oldLen)
    const toBase = baseOf(call, newFd)
    const to = readPath(call.memory, newPath, newLen)
    const { place } = await vfs.resolve(fromBase, from, false, call)
    // A file opened with no name is named through its descriptor.
    if (follow && place.kind === 'descriptor') await linkUnnamed(vfs, call, call.fds.need(place.fd).file, toBase, to)
    else await makeHardLink(vfs, call, fromBase, from, follow, toBase, to)
    return SUCCESS
  },
  async path_symlink (call: Call, target: number, targetLen: number, fd: number, path: number, pathLen: number) {
    await makeSymlink(vfsFor(call.kernel), call, readPath(call.memory, target, targetLen), baseOf(call, fd), readPath(call.memory, path, pathLen))
    return SUCCESS
  },
  async path_readlink (call: Call, fd: number, path: number, pathLen: number, buf: number, bufLen: number, usedPtr: number) {
    if (unsigned(bufLen) === 0) fail('EINVAL')
    const name = readPath(call.memory, path, pathLen)
    // An empty name is the descriptor itself, which only a link's own has something to say for.
    const own = name === '' ? call.fds.get(fd)?.file : undefined
    if (name === '' && !(own instanceof PathFile && own.target !== undefined)) fail('ENOENT')
    const target = own instanceof PathFile && own.target !== undefined ? await own.target(call) : await vfsFor(call.kernel).readlink(baseOf(call, fd), name, call)
    call.memory.u32(usedPtr, writeText(call.memory, buf, bufLen, target))
    return SUCCESS
  },
  /** The length it reports for a buffer too small counts the NUL, so what the C library then allocates holds it. */
  getcwd (call: Call, buf: number, lenPtr: number) {
    if ((call.process as KernelProcess).cwdRemoved === call.process.cwd) fail('ENOENT')
    const room = call.memory.readU32(lenPtr)
    const bytes = bytesOfText(call.process.cwd)
    if (bytes.length >= room) {
      call.memory.u32(lenPtr, bytes.length + 1)
      fail('ERANGE')
    }
    if (unsigned(buf) === 0) fail('EINVAL')
    call.memory.u32(lenPtr, bytes.length)
    call.memory.bytes(buf, bytes.length + 1).set([...bytes, 0])
    return SUCCESS
  },
  async chdir (call: Call, path: number, pathLen: number) {
    const vfs = vfsFor(call.kernel)
    const text = readPath(call.memory, path, pathLen)
    const stat = await vfs.stat(call.process.cwd, text, true, call)
    if (stat.filetype !== Filetypes.DIRECTORY) fail('ENOTDIR')
    if (!allows(stat, MAY.EXEC)) fail('EACCES')
    const { path: resolved } = await vfs.resolve(call.process.cwd, text, true, call)
    live(call)
    call.process.cwd = resolved
    ;(call.process as KernelProcess).cwdRemoved = undefined
    return SUCCESS
  }
}
