// A look at what the site ships, answered by the thread (../../shipped-names.ts): `stat`, `access`, the open of what is not there, and a file read whole.
// Everything else goes to the kernel, and so does a pointer that is none.

import { GuestMemory } from '../../../wasi/memory.js'
import { inodeFor } from '../../../wasi/inode.js'
import { VIRTUAL_ROOT } from '../../../virtual-root.js'
import { E } from '../../errno.js'
import { writeStat, writeStatx } from '../../kernel/meta/statbuf.js'
import { FILES_DEVICE, Filetypes, type FullFilestat } from '../../kernel/vfs/filestat.js'
import { SHIPPED_MS } from '../../kernel/programs/format.js'
import { MOST_PATH, NOTHING, ShippedLook, UNKNOWN } from '../../shipped-names.js'
import type { Guest, ImportFunction } from '../types.js'

const CALL = { ACCESS: 48, NEWFSTATAT: 79, STATX: 291, FACCESSAT2: 439, WHOLE: 10200 } as const
/** The C library's `AT_*` that change nothing for a file that is no link: SYMLINK_NOFOLLOW, NO_AUTOMOUNT. */
const HARMLESS = 0x801n
const LINUX_TYPES = 1n
/** STATX__RESERVED, which Linux refuses. */
const RESERVED = 0x80000000n
const MAY_WRITE = 2
const STAT_BYTES = 144
const STATX_BYTES = 256
const FD_WRITE = 64n
const ROOT = [...`${VIRTUAL_ROOT}/`].map((char) => char.charCodeAt(0))
const SHIPPED_NS = BigInt(SHIPPED_MS) * 1_000_000n
const MOST_LENGTH = MOST_PATH + ROOT.length

type Syscall = (number: number, a: bigint, b: bigint, c: bigint, d: bigint, e: bigint, f: bigint) => bigint

/** Puts them in `table` before what is there. */
export function shippedOver (guest: Guest, table: Map<string, ImportFunction | object>): void {
  const { shipped, files, programFolders = [] } = guest.run
  if (shipped === undefined) return
  const look = new ShippedLook(shipped)
  const { memory, channel } = guest
  /** Folders where a name that is not there may be a program the site serves. */
  const ofPrograms = programFolders.filter((path) => path === VIRTUAL_ROOT || path.startsWith(`${VIRTUAL_ROOT}/`)).map((path) => new TextEncoder().encode(`${path}/`))

  /** What is at the path that `at` points to: an entry, NOTHING or UNKNOWN. */
  const lookAt = (at: number, length?: number): number => {
    if (at === 0 || channel.lent || (length !== undefined && (length <= ROOT.length || length > MOST_LENGTH))) return UNKNOWN
    const room = memory.room(at, length ?? MOST_LENGTH)
    if (room < (length ?? ROOT.length)) return UNKNOWN
    const bytes = memory.bytes(at, room)
    for (let i = 0; i < ROOT.length; i++) if (bytes[i] !== ROOT[i]) return UNKNOWN
    const found = look.look(bytes, ROOT.length, length === undefined ? undefined : length - ROOT.length)
    if (found !== NOTHING) return found
    return ofPrograms.some((folder) => folder.every((byte, i) => bytes[i] === byte)) ? UNKNOWN : NOTHING
  }
  const statOf = (entry: number): FullFilestat => {
    const { size, mode, isFile } = look.about(entry)
    const times = { atimNs: SHIPPED_NS, mtimNs: SHIPPED_NS, ctimNs: SHIPPED_NS }
    const ino = look.inode(entry, inodeFor)
    return isFile ? { dev: FILES_DEVICE, ino, filetype: Filetypes.REGULAR_FILE, nlink: 1n, size: BigInt(size), ...times, mode, uid: 0 } : { dev: FILES_DEVICE, ino, filetype: Filetypes.DIRECTORY, size: 0n, ...times }
  }
  const pointer = (value: bigint): number => Number(BigInt.asUintN(32, value))
  /** The answer to a look at `path`, which `given` makes of what is there; undefined where the kernel has to say. */
  const answered = (path: bigint, given: (entry: number) => bigint | undefined): bigint | undefined => {
    const found = lookAt(pointer(path))
    if (found === UNKNOWN) return undefined
    if (found === NOTHING) return -BigInt(E.NOENT)
    return given(found)
  }
  const written = (to: number, length: number, write: (into: GuestMemory, at: number, stat: FullFilestat, types: bigint) => void) => (entry: number): bigint | undefined => {
    if (to === 0 || memory.room(to, length) < length) return undefined
    write(memory, to, statOf(entry), LINUX_TYPES)
    return 0n
  }
  const own = (number: number, a: bigint, path: bigint, c: bigint, d: bigint, e: bigint, f: bigint): bigint | undefined => {
    switch (number) {
      case CALL.STATX: return (c & ~HARMLESS) !== 0n || (d & RESERVED) !== 0n || f !== LINUX_TYPES ? undefined : answered(path, written(pointer(e), STATX_BYTES, writeStatx))
      case CALL.NEWFSTATAT: return (d & ~HARMLESS) !== 0n || e !== LINUX_TYPES ? undefined : answered(path, written(pointer(c), STAT_BYTES, writeStat))
      case CALL.ACCESS:
      case CALL.FACCESSAT2: {
        const wanted = Number(c)
        if ((wanted & ~7) !== 0 || (number === CALL.FACCESSAT2 && (d & ~1n) !== 0n)) return undefined
        return answered(path, (entry) => {
          const { isFile, mode } = look.about(entry)
          if (isFile) return (wanted & ~mode) !== 0 ? -BigInt(E.ACCES) : 0n
          // The folder is the program's own, which may have set a mode.
          return (wanted & MAY_WRITE) !== 0 ? undefined : 0n
        })
      }
      // (path, buffer, room): how many bytes the file has, which are in the buffer where it has room for all of them.
      case CALL.WHOLE: {
        const entry = lookAt(pointer(a))
        if (entry === NOTHING) return -BigInt(E.NOENT)
        const about = entry === UNKNOWN ? undefined : look.about(entry)
        const file = about?.isFile === true && (about.mode & 0o004) !== 0 ? files?.[about.block] : undefined
        if (about === undefined || file === undefined) return -BigInt(E.AGAIN)
        const [to, room] = [pointer(path), pointer(c)]
        if (about.size <= room && to !== 0) memory.bytes(to, about.size).set(file.subarray(about.from, about.from + about.size))
        return BigInt(about.size)
      }
      default: return undefined
    }
  }
  const syscall = table.get('syscall') as Syscall | undefined ?? ((...given) => BigInt(guest.call('syscall', ...given)))
  table.set('syscall', (number: number, a: bigint, b: bigint, c: bigint, d: bigint, e: bigint, f: bigint): bigint => {
    const answer = own(number, a, b, c, d, e, f)
    if (answer === undefined) return syscall(number, a, b, c, d, e, f)
    guest.attend()
    return answer
  })
  const readlink = table.get('path_readlink') as ((...args: number[]) => number) | undefined ?? ((...args) => guest.call('path_readlink', ...args))
  table.set('path_readlink', (dirfd: number, path: number, length: number, buffer: number, room: number, used: number): number => {
    const found = room === 0 || memory.room(buffer >>> 0, 1) < 1 || memory.room(used >>> 0, 4) < 4 ? UNKNOWN : lookAt(path >>> 0, length >>> 0)
    if (found === UNKNOWN) return readlink(dirfd, path, length, buffer, room, used)
    guest.attend()
    return found === NOTHING ? E.NOENT : E.INVAL
  })
  const open = table.get('path_open2') as ((...args: Array<number | bigint>) => number) | undefined ?? ((...args) => guest.call('path_open2', ...args))
  table.set('path_open2', (dirfd: number, lookup: number, path: number, length: number, oflags: number, rights: bigint, inheriting: bigint, flags: number, more: number, opened: number): number => {
    if (oflags === 0 && (rights & FD_WRITE) === 0n && lookAt(path >>> 0, length >>> 0) === NOTHING) { guest.attend(); return E.NOENT }
    return open(dirfd, lookup, path, length, oflags, rights, inheriting, flags, more, opened)
  })
}
