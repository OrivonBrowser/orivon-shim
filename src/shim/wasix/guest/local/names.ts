// A look at a name in a folder whose names the kernel has told this thread (../../names-known.ts), answered by the thread itself: `stat`, and an open to read
// that finds nothing. Everything else goes to the kernel, and so does a pointer that is none.

import { E } from '../../errno.js'
import { KnownNames, NamesTurn, PLAIN_PATH, STATX_BYTES } from '../../names-known.js'
import type { Guest, ImportFunction } from '../types.js'

const STATX = 291
/** The C library's `AT_*` that change nothing for a file that is no link: SYMLINK_NOFOLLOW, NO_AUTOMOUNT. */
const HARMLESS = 0x801n
/** Asks for Linux's file types (kernel/meta/statbuf.ts), which is how what the kernel tells is written. */
const LINUX_TYPES = 1n
/** STATX__RESERVED, which Linux refuses. */
const RESERVED = 0x80000000n
const FD_WRITE = 64n
const SLASH = 0x2f
const MOST_PATH = 1024

/** Puts `syscall` and `path_open2` in `table` before what is there. */
export function namesOver (guest: Guest, table: Map<string, ImportFunction | object>): void {
  if (guest.run.names === undefined) return
  const known = new KnownNames(new NamesTurn(guest.run.names))
  const { memory, channel } = guest
  /** The path at `at`, up to its NUL or for `length` bytes, where it is one this thread may know of. */
  const pathAt = (at: number, length?: number): string | undefined => {
    const room = at === 0 || length === 0 || (length ?? 0) > MOST_PATH ? 0 : memory.room(at, length ?? MOST_PATH)
    if (room <= 0 || (length !== undefined && room < length)) return undefined
    const bytes = memory.bytes(at, room)
    if (bytes[0] !== SLASH) return undefined
    const end = length ?? bytes.indexOf(0)
    // Its characters are looked at next: one that is not ASCII is not plain.
    const path = end <= 0 ? '' : String.fromCharCode(...bytes.subarray(0, end))
    return PLAIN_PATH.test(path) ? path : undefined
  }

  table.set('syscall', (number: number, dirfd: bigint, path: bigint, flags: bigint, mask: bigint, buffer: bigint, types: bigint): bigint => {
    if (number !== STATX || channel.lent) return BigInt(guest.call('syscall', number, dirfd, path, flags, mask, buffer, types))
    const to = Number(BigInt.asUintN(32, buffer))
    const usual = (flags & ~HARMLESS) === 0n && (mask & RESERVED) === 0n && types === LINUX_TYPES && to !== 0
    const asked = usual ? pathAt(Number(BigInt.asUintN(32, path))) : undefined
    const stat = asked === undefined || memory.room(to, STATX_BYTES) < STATX_BYTES ? undefined : known.look(asked)
    if (stat !== undefined) {
      if (stat !== null) {
        const into = memory.bytes(to, STATX_BYTES)
        into.fill(0)
        into.set(stat)
      }
      guest.attend()
      return stat === null ? -BigInt(E.NOENT) : 0n
    }
    const result = channel.call('syscall', [number, dirfd, path, flags, mask, buffer, types])
    // Before a signal's handler makes a call of its own.
    if (channel.answeredWithData) known.told(channel.answerData())
    guest.attend()
    return BigInt(result)
  })

  table.set('path_readlink', (dirfd: number, path: number, length: number, buffer: number, room: number, used: number): number => {
    // Every folder of a path is asked about in turn by realpath(), and most are no link.
    const usual = !channel.lent && room !== 0 && memory.room(buffer >>> 0, 1) >= 1 && memory.room(used >>> 0, 4) >= 4
    const asked = usual ? pathAt(path >>> 0, length >>> 0) : undefined
    const there = asked === undefined ? undefined : known.has(asked)
    if (there !== undefined) { guest.attend(); return there ? E.INVAL : E.NOENT }
    const result = channel.call('path_readlink', [dirfd, path, length, buffer, room, used])
    if (channel.answeredWithData) known.told(channel.answerData())
    guest.attend()
    return result
  })

  table.set('path_open2', (dirfd: number, lookup: number, path: number, length: number, oflags: number, rights: bigint, inheriting: bigint, flags: number, more: number, opened: number): number => {
    if (oflags === 0 && (rights & FD_WRITE) === 0n && !channel.lent) {
      const asked = pathAt(path >>> 0, length >>> 0)
      if (asked !== undefined && known.look(asked) === null) { guest.attend(); return E.NOENT }
    }
    return guest.call('path_open2', dirfd, lookup, path, length, oflags, rights, inheriting, flags, more, opened)
  })
}
