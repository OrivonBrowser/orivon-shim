// The path_* functions: opening, describing, creating, removing, renaming and
// linking a name under a directory descriptor. What each does once its path is
// resolved is ../path-ops.ts, shared with the WASI 0.2 filesystem.

import type { HostContext } from '../context.js'
import { type Op } from '../effects.js'
import { Errno } from '../errno.js'
import { type DirectoryEntry, PathError, type ResolvedPath } from '../fds.js'
import { encodeUtf8, unsigned } from '../memory.js'
import {
  type OpenIntent, createDirectory, createHardLink, createSymlink, filestatPath, openPath, readlink, removeDirectory,
  renamePath, resolveAt, setPathTimes, unlinkFile
} from '../path-ops.js'
import type { ImportFamily } from './family.js'
import { Oflags, Rights, SYMLINK_FOLLOW } from './flags.js'
import { denies } from './rights.js'
import { timesOf } from './times.js'

export function pathFunctions (ctx: HostContext): ImportFamily {
  const { fds, memory } = ctx

  const directory = (dirFd: number, right: bigint): DirectoryEntry => {
    const dir = fds.get(dirFd)
    if (dir === undefined) throw new PathError(Errno.BADF)
    if (dir.kind !== 'directory') throw new PathError(Errno.NOTDIR)
    if (denies(dir, right)) throw new PathError(Errno.NOTCAPABLE)
    return dir
  }

  const resolve = (dirFd: number, pathPtr: number, pathLen: number, right: bigint, follow: boolean = false): Op<ResolvedPath> => {
    const dir = directory(dirFd, right)
    return resolveAt(ctx, dir, memory.string(pathPtr, pathLen), follow)
  }

  return {
    sync: {},
    ops: {
      * path_open (dirFd: number, dirflags: number, pathPtr: number, pathLen: number, oflags: number,
        rightsBase: bigint, rightsInheriting: bigint, fdflags: number, openedFdPtr: number) {
        const parent = directory(dirFd, Rights.PATH_OPEN)
        const creat = (oflags & Oflags.CREAT) !== 0
        if (creat && denies(parent, Rights.PATH_CREATE_FILE)) return Errno.NOTCAPABLE
        const excl = (oflags & Oflags.EXCL) !== 0
        const resolved = yield * resolveAt(ctx, parent, memory.string(pathPtr, pathLen), (dirflags & SYMLINK_FOLLOW) !== 0 && !(creat && excl))
        const trunc = (oflags & Oflags.TRUNC) !== 0
        // O_TRUNC changes what is there before there is a descriptor to narrow, so the directory has to hold the right.
        if (trunc && denies(parent, Rights.PATH_FILESTAT_SET_SIZE)) return Errno.NOTCAPABLE
        const write = (rightsBase & Rights.FD_WRITE) !== 0n || trunc
        const intent: OpenIntent = { read: (rightsBase & Rights.FD_READ) !== 0n || !write, write, creat, excl, trunc }
        const opened = yield * openPath(ctx, resolved, intent, (oflags & Oflags.DIRECTORY) !== 0)
        // A descriptor under a narrowed directory holds no more than the directory passes on.
        const narrowed = parent.rights === undefined
          ? {}
          : { rights: BigInt.asUintN(64, rightsBase) & (parent.inheriting ?? 0n), inheriting: BigInt.asUintN(64, rightsInheriting) & (parent.inheriting ?? 0n) }
        memory.u32(openedFdPtr, fds.add(opened.kind === 'directory'
          ? { kind: 'directory', path: opened.path, ...narrowed }
          : { kind: 'file', path: opened.path, handle: opened.handle, readable: intent.read, writable: intent.write, fdflags, position: 0, ...narrowed }))
        return Errno.SUCCESS
      },
      * path_filestat_get (dirFd: number, flags: number, pathPtr: number, pathLen: number, bufPtr: number) {
        const resolved = yield * resolve(dirFd, pathPtr, pathLen, Rights.PATH_FILESTAT_GET, (flags & SYMLINK_FOLLOW) !== 0)
        memory.filestat(bufPtr, yield * filestatPath(ctx, resolved))
        return Errno.SUCCESS
      },
      * path_filestat_set_times (dirFd: number, flags: number, pathPtr: number, pathLen: number, atim: bigint, mtim: bigint, fstFlags: number) {
        // A contradictory request is INVAL before the path is looked at.
        const times = timesOf(atim, mtim, fstFlags)
        if (typeof times === 'number') return times
        const resolved = yield * resolve(dirFd, pathPtr, pathLen, Rights.PATH_FILESTAT_SET_TIMES, (flags & SYMLINK_FOLLOW) !== 0)
        yield * setPathTimes(ctx, resolved, times.atimeNs, times.mtimeNs)
        return Errno.SUCCESS
      },
      * path_create_directory (dirFd: number, pathPtr: number, pathLen: number) {
        yield * createDirectory(yield * resolve(dirFd, pathPtr, pathLen, Rights.PATH_CREATE_DIRECTORY))
        return Errno.SUCCESS
      },
      * path_remove_directory (dirFd: number, pathPtr: number, pathLen: number) {
        yield * removeDirectory(ctx, yield * resolve(dirFd, pathPtr, pathLen, Rights.PATH_REMOVE_DIRECTORY))
        return Errno.SUCCESS
      },
      * path_unlink_file (dirFd: number, pathPtr: number, pathLen: number) {
        yield * unlinkFile(ctx, yield * resolve(dirFd, pathPtr, pathLen, Rights.PATH_UNLINK_FILE))
        return Errno.SUCCESS
      },
      * path_rename (oldFd: number, oldPtr: number, oldLen: number, newFd: number, newPtr: number, newLen: number) {
        const from = yield * resolve(oldFd, oldPtr, oldLen, Rights.PATH_RENAME_SOURCE)
        const to = yield * resolve(newFd, newPtr, newLen, Rights.PATH_RENAME_TARGET)
        yield * renamePath(ctx, from, to)
        return Errno.SUCCESS
      },
      * path_symlink (targetPtr: number, targetLen: number, dirFd: number, pathPtr: number, pathLen: number) {
        const target = memory.string(targetPtr, targetLen)
        yield * createSymlink(ctx, yield * resolve(dirFd, pathPtr, pathLen, Rights.PATH_SYMLINK), target)
        return Errno.SUCCESS
      },
      * path_link (oldFd: number, oldFlags: number, oldPtr: number, oldLen: number, newFd: number, newPtr: number, newLen: number) {
        const from = yield * resolve(oldFd, oldPtr, oldLen, Rights.PATH_LINK_SOURCE, (oldFlags & SYMLINK_FOLLOW) !== 0)
        const to = yield * resolve(newFd, newPtr, newLen, Rights.PATH_LINK_TARGET)
        yield * createHardLink(ctx, from, to)
        return Errno.SUCCESS
      },
      * path_readlink (dirFd: number, pathPtr: number, pathLen: number, bufPtr: number, bufLen: number, usedPtr: number) {
        const resolved = yield * resolve(dirFd, pathPtr, pathLen, Rights.PATH_READLINK)
        const target = encodeUtf8(yield * readlink(ctx, resolved))
        // Cut to the buffer, as readlink(2) does.
        const taken = target.subarray(0, unsigned(bufLen))
        memory.bytes(bufPtr, taken.length).set(taken)
        memory.u32(usedPtr, taken.length)
        return Errno.SUCCESS
      }
    }
  }
}
