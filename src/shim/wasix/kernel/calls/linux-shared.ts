// Shared memory: `shmget` and its kind, and the calls the C library makes for a shared `mmap`. All of it is in the
// family's arena, so a program that has not got the arena is told ENOSYS, and its library does what it did before.

import { ARENA_PAGES, PAGE } from '../../arena/layout.js'
import { Gone } from '../call.js'
import { E } from '../errno.js'
import { copiesMadeBy } from '../shared/copies.js'
import { ownerOf } from '../shared/copies-of.js'
import { fileRegion } from '../shared/files.js'
import { followedBy } from '../shared/followed.js'
import { keepRobustList } from '../shared/robust.js'
import { usesArena } from '../shared/program.js'
import { inArena, mappingsFor, pagesOf } from '../shared/mappings.js'
import { MOST_SEGMENTS, segmentsFor, type Segment } from '../shared/sysv.js'
import type { Call } from '../types.js'
import { Positioned } from '../vfs/positioned.js'
import { MemoryFile } from '../vfs/memory.js'
import { behindOwn, mapOwn, unmapOwn } from '../shared/own-memory.js'
import { caughtUp } from '../sockets/page-server.js'
import type { LinuxCalls, LinuxHandler } from './linux.js'

const PROT_WRITE = 2
const MAP_ANON = 0x20
const MADV = { DONTNEED: 4, REMOVE: 9, DONTFORK: 10, DOFORK: 11 } as const
const IPC = { RMID: 0, SET: 1, STAT: 2, SHM_STAT: 13, SHM_STAT_ANY: 15, LOCK: 11, UNLOCK: 12, INFO: 3, SHM_INFO: 14, IPC_64: 0x100 } as const
const SHM = { RDONLY: 0o10000, RND: 0o20000 } as const
const SHMID_BYTES = 88
const SHM_DEST = 0o1000
const SHM_LOCKED = 0o2000
/** `struct shminfo`, five words and four unused; `struct shm_info`, an int and five words. */
const INFO_BYTES = { [IPC.INFO]: 36, [IPC.SHM_INFO]: 24 } as const

const address = (value: bigint): number => Number(BigInt.asUintN(32, value))
const int = (value: bigint): number => Number(BigInt.asIntN(32, value))

/** `struct shmid_ds`: ipc_perm (key 0, uid 4, gid 8, cuid 12, cgid 16, mode 20), then segsz 36, atime 40, dtime 48, ctime 56, cpid 64, lpid 68, nattch 72. */
function describe (call: Call, at: number, segment: Segment, attached: number): void {
  call.memory.bytes(at, SHMID_BYTES).fill(0)
  const words: Array<[number, number]> = [[0, segment.key], [4, segment.uid], [8, segment.gid], [12, segment.cuid], [16, segment.cgid], [20, segment.mode | (segment.removed ? SHM_DEST : 0) | (segment.locked === true ? SHM_LOCKED : 0)], [36, segment.size], [64, segment.cpid], [68, segment.lpid], [72, attached]]
  for (const [offset, value] of words) call.memory.u32(at + offset, value >>> 0)
  for (const [offset, value] of [[40, segment.atime], [48, segment.dtime], [56, segment.ctime]] as const) call.memory.u64(at + offset, BigInt(value))
}

/** What `ipcs` asks: the limits, or what is in use. Answers the highest position `SHM_STAT` takes. */
function limits (call: Call, what: typeof IPC.INFO | typeof IPC.SHM_INFO, at: number): number {
  const all = segmentsFor(call.kernel).all()
  call.memory.bytes(at, INFO_BYTES[what]).fill(0)
  const pages = all.reduce((sum, segment) => sum + pagesOf(segment.size), 0)
  const words: Array<[number, number]> = what === IPC.INFO
    ? [[0, ARENA_PAGES * PAGE - 1], [4, 1], [8, MOST_SEGMENTS], [12, MOST_SEGMENTS], [16, ARENA_PAGES]]
    : [[0, all.length], [4, pages], [8, pages]]
  for (const [offset, value] of words) call.memory.u32(at + offset, value)
  return Math.max(0, all.length - 1)
}

function control (call: Call, id: number, command: number, at: number): number {
  const segments = segmentsFor(call.kernel)
  const what = command & ~IPC.IPC_64
  if (what === IPC.INFO || what === IPC.SHM_INFO) return limits(call, what, at)
  // `ipcs` asks by position, which is told as the number here.
  const byIndex = what === IPC.SHM_STAT || what === IPC.SHM_STAT_ANY
  const segment = byIndex ? segments.all()[id] : segments.get(id)
  if (segment === undefined) return -E.INVAL
  const { euid } = call.process.credentials
  const owner = euid === segment.uid || euid === segment.cuid || euid === 0
  switch (what) {
    case IPC.STAT:
    case IPC.SHM_STAT:
    case IPC.SHM_STAT_ANY:
      if ((segment.mode & 0o400) === 0) return -E.ACCES
      describe(call, at, segment, segments.attached(segment))
      return byIndex ? segment.id : 0
    case IPC.SET:
      if (!owner) return -E.PERM
      segment.uid = call.memory.readU32(at + 4)
      segment.gid = call.memory.readU32(at + 8)
      segment.mode = call.memory.readU32(at + 20) & 0o777
      segment.ctime = Math.floor(Date.now() / 1000)
      return 0
    case IPC.RMID:
      if (!owner) return -E.PERM
      segments.remove(id)
      return 0
    case IPC.LOCK:
    case IPC.UNLOCK:
      if (!owner) return -E.PERM
      segment.locked = what === IPC.LOCK
      return 0
    default:
      return -E.INVAL
  }
}

/** `mmap(MAP_SHARED)` of memory with no file (`fd` -1) or of an open file. Answers the address. */
async function map (call: Call, fd: number, length: number, offset: number, flags: number, prot: number): Promise<number> {
  if (!usesArena(call.process.program)) {
    const file = (flags & MAP_ANON) !== 0 ? undefined : call.fds.get(fd)?.file
    if (file instanceof Positioned && file.node !== undefined && length > 0 && ownerOf(call.process).followed === undefined) {
      await copiesMadeBy(call.kernel, call.process)?.refused(call.thread, fd, file, offset, length, (prot & PROT_WRITE) !== 0)
    }
    return -E.NOSYS
  }
  if (length === 0) return -E.INVAL
  const mappings = mappingsFor(call.kernel)
  const anonymous = (flags & MAP_ANON) !== 0
  const file = anonymous ? undefined : call.fds.need(fd).file
  if (file?.pathOnly === true) return -E.BADF
  // A mapping of /dev/zero is memory with no file.
  if (file === undefined || file.kind === 'device') {
    const region = mappings.anonymous(length)
    return mappings.map(call.process, region, region.address, length, prot)
  }
  if (offset % PAGE !== 0) return -E.INVAL
  if (!(file instanceof Positioned) || file.node === undefined) return -E.NODEV
  const write = (prot & PROT_WRITE) !== 0
  if (!file.readable || (write && !file.writable)) return -E.ACCES
  if (write && file.writeSealed) return -E.PERM
  // It has that part in its own memory, at a fixed address of its choice: one that is stored in cannot be here as well.
  if (ownerOf(call.process).followed?.shows(file.node, offset, pagesOf(length) * PAGE, write) === true) return -E.NOMEM
  return await fileRegion(mappings, file.node, file, offset + pagesOf(length) * PAGE, write, (region) => {
    // The program ended while the file loaded: its mappings have gone already.
    if (call.thread.ended || call.process.status !== undefined) {
      if (region.maps === 0) mappings.track(region.unused())
      throw new Gone()
    }
    return mappings.map(call.process, region, region.address + offset, length, prot)
  })
}

async function sync (call: Call, at: number, length: number): Promise<number> {
  const found = mappingsFor(call.kernel).covering(call.process, at, length)
  for (const { region } of found) await region.sync?.()
  return 0
}

/** No library maps below its second page of 64 KiB, where a program's own data begins; no descriptor is as large unless a program opened that many. */
const FIRST_MAPPED = PAGE
/** How a memfd is let go of: unmapped, once who is behind has caught up; the wait alone, before the library takes its lock; the unmapping alone. */
const LET_GO = { ALL: 0, WAIT: 1, UNMAP: 2 } as const

/** What the library maps in the program's own memory (shared/followed.ts). */
const followMap: LinuxHandler = async (call, at, length, fd, offset, prot, again) => {
  if (offset < 0n || address(at) % PAGE !== 0 || length === 0n) return -E.INVAL
  call.memory.bytes(address(at), address(length))
  return await followedBy(call).map(call, address(at), address(length), int(fd), Number(offset), int(prot), again !== 0n)
}

const followMove: LinuxHandler = async (call, at, length, to, newLength, offset) => {
  // Where it is, it can only grow: what a mapping loses at its end is given back (10027).
  if (newLength === 0n || (address(to) === address(at) && offset < 0n && address(newLength) <= address(length))) return -E.INVAL
  call.memory.bytes(address(to), address(newLength))
  return await followedBy(call).move(call, address(at), address(length), address(to), address(newLength), Number(offset))
}

/** A memfd the program keeps in its own memory (shared/own-memory.ts): where it lies. */
const holdMemfd: LinuxHandler = (call, fd, at, length, offset) => {
  const { file } = call.fds.need(int(fd))
  if (!(file instanceof MemoryFile) || file.seals === undefined) return -E.NODEV
  return mapOwn(call.process, file.node, address(at), address(length), Number(offset))
}

/** That it lies there no more. */
const letGoOfMemfd = (call: Call, at: bigint, length: bigint, mode: bigint): number | Promise<number> => {
  const how = int(mode)
  const behind = how === LET_GO.WAIT ? behindOwn(call.process, address(at), address(length)) : unmapOwn(call.process, address(at), address(length))
  if (how === LET_GO.UNMAP) return 0
  return behind.length === 0 ? 0 : caughtUp(call, behind).then(() => 0)
}

/**
 * Whether an address the library names as the arena's is the program's own: a program without the arena has its own memory there, once it has grown past 3 GiB,
 * and the library, which tells the two apart by the address alone, knows it as its own when it hands it out and no more when it is asked about it.
 */
const isOwn = (call: Call): boolean => !usesArena(call.process.program)

export const linuxShared: LinuxCalls = {
  99: (call, list, size) => {
    // `struct robust_list_head` is three words.
    if (address(size) !== 12) return -E.INVAL
    keepRobustList(call, address(list))
    return 0
  },
  194: (call, key, size, flags) => segmentsFor(call.kernel).open(call.process, int(key), address(size), int(flags)),
  195: (call, id, command, at) => control(call, int(id), int(command), address(at)),
  196: (call, id, at, flags) => {
    const segments = segmentsFor(call.kernel)
    if (!usesArena(call.process.program)) {
      // An id that names nothing is EINVAL whatever the program is.
      segments.get(int(id))
      return -E.NOSYS
    }
    const wanted = address(at)
    const found = segments.attach(call.process, int(id), (int(flags) & SHM.RDONLY) === 0)
    // A segment has one address, which every program sees it at.
    if (wanted !== 0 && ((int(flags) & SHM.RND) === 0 ? wanted : wanted - wanted % 4096) !== found) {
      segments.detach(call.process, found)
      return -E.INVAL
    }
    return found
  },
  197: (call, at) => {
    segmentsFor(call.kernel).detach(call.process, address(at))
    return 0
  },
  // A memfd the program keeps in its own memory; programs linked before these numbers call 10025 and 10026, told apart below.
  10030: holdMemfd,
  10031: letGoOfMemfd,
  10020: async (call, fd, length, offset, flags, prot) => await map(call, int(fd), address(length), Number(offset), int(flags), int(prot)),
  10021: (call, at, length) => {
    const writing = mappingsFor(call.kernel).unmap(call.process, address(at), address(length))
    return writing === undefined ? 0 : writing.then(() => 0)
  },
  10022: async (call, at, length) => isOwn(call) ? 0 : await sync(call, address(at), address(length)),
  10023: (call, at, from, to, flags) => isOwn(call)
    ? address(to) <= address(from) ? address(at) : -E.NOMEM
    : mappingsFor(call.kernel).remap(call.process, address(at), address(from), address(to), (int(flags) & 1) !== 0),
  10024: (call, at, length, advice) => {
    const start = address(at)
    if (!inArena(start)) return -E.INVAL
    if (isOwn(call)) {
      // Dropped pages read as zero, which an engine counts on for the pages it hands out again.
      if (int(advice) === MADV.DONTNEED || int(advice) === MADV.REMOVE) call.memory.bytes(start, address(length)).fill(0)
      return 0
    }
    const mappings = mappingsFor(call.kernel)
    const found = mappings.covering(call.process, start, address(length))
    if (int(advice) === MADV.DONTFORK || int(advice) === MADV.DOFORK) {
      for (const mapping of found) mappings.forks(mapping, int(advice) === MADV.DOFORK)
    }
    return 0
  },
  // Two libraries gave these numbers a meaning each, and programs of both are published: what a call names first tells them
  // apart. (address, length, fd, ..) follows a mapping, and (fd, address, ..) is a memfd held.
  10025: (call, first, ...rest) => address(first) >= FIRST_MAPPED ? followMap(call, first, ...rest) : holdMemfd(call, first, ...rest),
  // (address, length, to, ..) moves a mapping, and (address, length, mode) lets go of a memfd.
  10026: (call, at, length, third, ...rest) => address(third) > LET_GO.UNMAP ? followMove(call, at, length, third, ...rest) : letGoOfMemfd(call, at, length, third),
  10027: async (call, at, length) => await followedBy(call).unmap(address(at), address(length)),
  10028: async (call, at, length) => await followedBy(call).sync(address(at), address(length)),
  10029: async (call, at, length, prot) => await followedBy(call).protect(address(at), address(length), int(prot))
}
