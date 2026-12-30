// A file's metadata, by Linux's numbers: stat, chmod, chown, access, the times, and the mode of what is about to be made.

import { nowFor } from '../vfs/vfs.js'
import { USER } from '../../../user.js'
import { E, refuse } from '../errno.js'
import { allows, MAY, modeOf } from '../meta/access.js'
import { willCreate } from '../meta/create.js'
import { tellNames } from '../meta/tell-names.js'
import { NO_TYPE, group, typesAsked, writeStat, writeStatx } from '../meta/statbuf.js'
import { fdSubject, pathSubject, type Subject } from '../meta/subject.js'
import type { Call } from '../types.js'
import { Filetypes, type FullFilestat } from '../vfs/filestat.js'
import { RegularFile } from '../vfs/file.js'
import { vfsFor } from '../vfs/index.js'
import { from, int, pathAt, pointer } from './linux-files.js'
import type { LinuxCalls, LinuxHandler } from './linux.js'

/** `fstat` of an open file. The site's own ends of a program's standard files are pipes, as a parent on Linux makes them. */
async function openStat (call: Call, fd: number): Promise<FullFilestat> {
  const { file } = call.fds.need(fd)
  const stat = await file.stat(call) as FullFilestat
  if (file instanceof RegularFile) { await vfsFor(call.kernel).copies.asked(call.fds, file, Number(stat.size)); return stat }
  if (file.kind === 'stream' && stat.filetype === Filetypes.SOCKET) return { ...stat, filetype: PIPE }
  // eventfd, epoll and their like are Linux's nameless inodes: a mode with no file type, for their owner alone. A message
  // queue waits like them, and is a file.
  const nameless = (file.kind === 'event' || file.kind === 'epoll') && stat.filetype !== Filetypes.REGULAR_FILE
  return nameless ? { ...stat, filetype: NO_TYPE, mode: 0o600 } : stat
}

/** What a pipe's `stat` has for a filetype: preview 1 names none. */
const PIPE = 0
/** The C library's `AT_*` (`fcntl.h`); AT_EACCESS is 0, the real and effective user being one. */
const AT = { FDCWD: -2, NOFOLLOW: 1, EMPTY_PATH: 0x1000, NO_AUTOMOUNT: 0x800, STATX_SYNC: 0x6000 } as const
const UTIME_NOW = -1
const UTIME_OMIT = -2
const S_ISUID = 0o4000
const S_ISGID = 0o2000

/** Whether a call with `flags` means the descriptor itself. */
function itself (dirfd: bigint, path: string, flags: number): boolean {
  return path === '' && (flags & AT.EMPTY_PATH) !== 0 && int(dirfd) !== AT.FDCWD
}

async function statOf (call: Call, dirfd: bigint, pathPtr: bigint, flags: number): Promise<FullFilestat> {
  const path = pointer(pathPtr) === 0 && (flags & AT.EMPTY_PATH) !== 0 ? '' : pathAt(call, pathPtr)
  if (itself(dirfd, path, flags)) return await openStat(call, int(dirfd))
  const vfs = vfsFor(call.kernel)
  if (path === '') {
    if ((flags & AT.EMPTY_PATH) === 0) return refuse(E.NOENT)
    return await vfs.stat('/', call.process.cwd, true, call)
  }
  return await vfs.stat(from(call, dirfd, path), path, (flags & AT.NOFOLLOW) === 0, call)
}

/** Writes what is at the path with `write`: in this turn where it is known (Vfs.glance), and then `isKnown` hears of the path first. */
function statInto (call: Call, dirfd: bigint, pathPtr: bigint, flags: number, write: (stat: FullFilestat) => void, isKnown?: (path: string) => void): number | Promise<number> {
  const path = pointer(pathPtr) === 0 ? '' : pathAt(call, pathPtr)
  const known = path === '' ? undefined : vfsFor(call.kernel).glance(from(call, dirfd, path), path, call)
  // Threads look for what the site ships by themselves, once they are told what the app has beside it.
  const learns = path !== '' && vfsFor(call.kernel).learn(path)
  if (known !== undefined && !learns) isKnown?.(path)
  if (known === null) return -E.NOENT
  if (known === undefined) {
    const asked = statOf(call, dirfd, pathPtr, flags).then((stat) => { write(stat); return 0 })
    return learns ? asked.finally(() => { vfsFor(call.kernel).learn(path) }) : asked
  }
  write(known)
  return 0
}

const newfstatat: LinuxHandler = (call, dirfd, pathPtr, buf, flags, types) => {
  if ((int(flags) & ~(AT.NOFOLLOW | AT.EMPTY_PATH | AT.NO_AUTOMOUNT)) !== 0) return -E.INVAL
  return statInto(call, dirfd, pathPtr, int(flags), (stat) => { writeStat(call.memory, pointer(buf), stat, typesAsked(call.process, types)) })
}

const fstat: LinuxHandler = async (call, fd, buf, types) => {
  writeStat(call.memory, pointer(buf), await openStat(call, int(fd)), typesAsked(call.process, types))
  return 0
}

const statx: LinuxHandler = (call, dirfd, pathPtr, flags, mask, buf, types) => {
  if ((int(flags) & ~(AT.NOFOLLOW | AT.EMPTY_PATH | AT.NO_AUTOMOUNT | AT.STATX_SYNC)) !== 0) return -E.INVAL
  if ((int(flags) & AT.STATX_SYNC) === AT.STATX_SYNC || (pointer(mask) & 0x80000000) !== 0) return -E.INVAL
  return statInto(call, dirfd, pathPtr, int(flags), (stat) => { writeStatx(call.memory, pointer(buf), stat, typesAsked(call.process, types)) }, (path) => { tellNames(call, path) })
}

/** The file a path call names, or the descriptor itself. */
async function subjectOf (call: Call, dirfd: bigint, pathPtr: bigint, flags: number): Promise<Subject> {
  const path = pointer(pathPtr) === 0 ? '' : pathAt(call, pathPtr)
  if (itself(dirfd, path, flags)) return await fdSubject(call, int(dirfd))
  if (path === '') return (flags & AT.EMPTY_PATH) !== 0 ? await pathSubject(call, '/', call.process.cwd, true) : refuse(E.NOENT)
  return await pathSubject(call, from(call, dirfd, path), path, (flags & AT.NOFOLLOW) === 0)
}

const owns = (subject: Subject): boolean => (subject.stat.uid ?? USER.uid) === USER.uid

async function chmod (subject: Subject, mode: number): Promise<number> {
  if (subject.stat.filetype === Filetypes.SYMBOLIC_LINK) return -E.NOTSUP
  if (!owns(subject) || subject.setMode === undefined) return -E.PERM
  await subject.setMode(mode & 0o7777)
  return 0
}

async function chown (call: Call, subject: Subject, uid: number, gid: number): Promise<number> {
  if (uid === -1 && gid === -1) return 0
  const { groups, egid } = call.process.credentials
  if (!owns(subject) || (uid !== -1 && uid !== USER.uid) || (gid !== -1 && gid !== group(subject.stat) && gid !== egid && gid !== USER.gid && !groups.includes(gid))) return -E.PERM
  const mode = modeOf(subject.stat)
  // A new owner, even the same one, takes the set-id bits from a file.
  const cleared = mode & ~(S_ISUID | ((mode & 0o010) !== 0 ? S_ISGID : 0))
  if (subject.stat.filetype === Filetypes.REGULAR_FILE && cleared !== mode && subject.setMode !== undefined) await subject.setMode(cleared)
  else await subject.touch()
  return 0
}

async function access (call: Call, dirfd: bigint, pathPtr: bigint, wanted: number, flags: number): Promise<number> {
  if ((wanted & ~7) !== 0 || (flags & ~(AT.NOFOLLOW | AT.EMPTY_PATH)) !== 0) return -E.INVAL
  const stat = await statOf(call, dirfd, pathPtr, flags).finally(() => { if (pointer(pathPtr) !== 0) vfsFor(call.kernel).learn(pathAt(call, pathPtr)) })
  return allows(stat, wanted) ? 0 : -E.ACCES
}

interface AskedTime { readonly ns: bigint | undefined, readonly now: boolean }

function timeAt (call: Call, at: number): AskedTime | undefined {
  const seconds = BigInt.asIntN(64, call.memory.readU64(at))
  const nanos = call.memory.readU32(at + 8) | 0
  if (nanos === UTIME_NOW) return { ns: undefined, now: true }
  if (nanos === UTIME_OMIT) return { ns: undefined, now: false }
  if (nanos < 0 || nanos > 999_999_999) return undefined
  return { ns: seconds * 1_000_000_000n + BigInt(nanos), now: false }
}

const utimensat: LinuxHandler = async (call, dirfd, pathPtr, times, flags) => {
  if ((int(flags) & ~(AT.NOFOLLOW | AT.EMPTY_PATH)) !== 0) return -E.INVAL
  const at = pointer(times)
  const now = { ns: undefined, now: true }
  const atime = at === 0 ? now : timeAt(call, at)
  const mtime = at === 0 ? now : timeAt(call, at + 16)
  if (atime === undefined || mtime === undefined) return -E.INVAL
  // No path names the descriptor itself, as `futimens` asks.
  if (pointer(pathPtr) === 0 && int(dirfd) === AT.FDCWD) return -E.FAULT
  const subject = pointer(pathPtr) === 0
    ? await fdSubject(call, int(dirfd))
    : await subjectOf(call, dirfd, pathPtr, int(flags))
  if (atime.ns === undefined && !atime.now && mtime.ns === undefined && !mtime.now) return 0
  // Only the owner sets a time of their choosing.
  if (!owns(subject) && !((atime.now && mtime.now) && allows(subject.stat, MAY.WRITE))) return atime.now && mtime.now ? -E.ACCES : -E.PERM
  const instant = nowFor(subject.stat.mtimNs)
  await subject.setTimes(atime.now ? instant : atime.ns, mtime.now ? instant : mtime.ns, instant)
  return 0
}

const creationMode: LinuxHandler = (call, mode) => {
  willCreate(call.thread, int(mode))
  return 0
}

export const linuxMeta: LinuxCalls = {
  48: async (call, dirfd, path, mode) => await access(call, dirfd, path, int(mode), 0),
  52: async (call, fd, mode) => await chmod(await fdSubject(call, int(fd)), int(mode)),
  53: async (call, dirfd, path, mode) => await chmod(await subjectOf(call, dirfd, path, 0), int(mode)),
  54: async (call, dirfd, path, uid, gid, flags) => {
    if ((int(flags) & ~(AT.NOFOLLOW | AT.EMPTY_PATH)) !== 0) return -E.INVAL
    return await chown(call, await subjectOf(call, dirfd, path, int(flags)), int(uid), int(gid))
  },
  55: async (call, fd, uid, gid) => await chown(call, await fdSubject(call, int(fd)), int(uid), int(gid)),
  79: newfstatat,
  80: fstat,
  88: utimensat,
  291: statx,
  439: async (call, dirfd, path, mode, flags) => await access(call, dirfd, path, int(mode), int(flags)),
  452: async (call, dirfd, path, mode, flags) => {
    if ((int(flags) & ~(AT.NOFOLLOW | AT.EMPTY_PATH)) !== 0) return -E.INVAL
    return await chmod(await subjectOf(call, dirfd, path, int(flags)), int(mode))
  },
  10160: creationMode
}
