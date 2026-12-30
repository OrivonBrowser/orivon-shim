// The sysroot's `struct stat` and `struct statx` (32-bit `long`, 64-bit times and offsets), filled from a FullFilestat.

import { USER } from '../../../user.js'
import type { GuestMemory } from '../../../wasi/memory.js'
import type { ModuleInfo } from '../../module-info.js'
import { Filetypes, type FullFilestat, shownSize } from '../vfs/filestat.js'
import { modeOf } from './access.js'

/** The filetype of what Linux gives none: an eventfd, an epoll. */
export const NO_TYPE = -1

/**
 * What a program passes in the argument after a call's last, to be told a file's type in Linux's `S_IF*`, which the sysroot's
 * `__mode_t.h` gives. A program of an earlier library passes 0 there.
 */
export const LINUX_TYPES = 1n

/** By program: whether a call that passes 0 is told Linux's numbers all the same. */
const unsaid = new WeakMap<ModuleInfo, bigint>()

/**
 * What `passed` asks for. Between the library that had two numbers of its own and the one that passes the mark came one
 * with Linux's numbers and no mark. Its programs are known by `__orivon_preempt`, and those built with it before
 * that by `intl`, which only they ask for, without the `__orivon_shared` that every program before them exports.
 */
export function typesAsked (by: { readonly program: { readonly info: ModuleInfo } }, passed: bigint): bigint {
  if (passed === LINUX_TYPES) return passed
  const { info } = by.program
  let types = unsaid.get(info)
  if (types === undefined) {
    const exported = (name: string): boolean => info.exports.some((entry) => entry.name === name)
    types = exported('__orivon_preempt') || (info.imports.some(({ module, name }) => module === 'orivon_32v1' && name === 'intl') && !exported('__orivon_shared')) ? LINUX_TYPES : 0n
    unsaid.set(info, types)
  }
  return types
}

/** `S_IF*`, with a named pipe's and a socket's as the program's library numbers them. */
export function typeBits (types: bigint): { readonly BLK: number, readonly CHR: number, readonly DIR: number, readonly LNK: number, readonly REG: number, readonly FIFO: number, readonly SOCK: number, readonly MASK: number } {
  const [FIFO, SOCK, MASK] = types === LINUX_TYPES ? [0o10000, 0o140000, 0o170000] : [0o140000, 0o160000, 0o160000]
  return { BLK: 0o60000, CHR: 0o20000, DIR: 0o40000, LNK: 0o120000, REG: 0o100000, FIFO, SOCK, MASK }
}

function formatOf (filetype: number, types: bigint): number {
  const is = typeBits(types)
  switch (filetype) {
    case 1: return is.BLK
    case Filetypes.CHARACTER_DEVICE: return is.CHR
    case Filetypes.DIRECTORY: return is.DIR
    case Filetypes.REGULAR_FILE: return is.REG
    case 5:
    case Filetypes.SOCKET: return is.SOCK
    case Filetypes.SYMBOLIC_LINK: return is.LNK
    case NO_TYPE: return 0
    default: return is.FIFO
  }
}

const BLOCK_SIZE = 4096
const second = 1_000_000_000n

/** The nanoseconds past the whole second below: a time before 1970 counts back from 1970, its fraction still forward. */
const fraction = (time: bigint): bigint => ((time % second) + second) % second
const seconds = (time: bigint): bigint => (time - fraction(time)) / second
/** In 512-byte units, of whole 4096-byte blocks; a short link is kept in its name's entry and takes none. */
const blocks = (stat: FullFilestat): bigint => stat.filetype === Filetypes.SYMBOLIC_LINK ? 0n : (shownSize(stat) + 4095n) / 4096n * 8n
const owner = (stat: FullFilestat): number => stat.uid ?? USER.uid
export const group = (stat: FullFilestat): number => stat.gid ?? (stat.uid === 0 ? 0 : USER.gid)

/** `struct stat`, 144 bytes: dev 0, ino 8, nlink 16, mode 24, uid 28, gid 32, rdev 40, size 48, blksize 56, blocks 64, atim 72, mtim 88, ctim 104. */
export function writeStat (memory: GuestMemory, at: number, stat: FullFilestat, types: bigint): void {
  memory.bytes(at, 144).fill(0)
  memory.u64(at, stat.dev ?? 0n)
  memory.u64(at + 8, stat.ino)
  memory.u64(at + 16, stat.nlink ?? 1n)
  memory.u32(at + 24, formatOf(stat.filetype, types) | modeOf(stat))
  memory.u32(at + 28, owner(stat))
  memory.u32(at + 32, group(stat))
  memory.u64(at + 40, stat.rdev ?? 0n)
  memory.u64(at + 48, shownSize(stat))
  memory.u32(at + 56, BLOCK_SIZE)
  memory.u64(at + 64, blocks(stat))
  const times = [stat.atimNs ?? stat.mtimNs, stat.mtimNs, stat.ctimNs ?? stat.mtimNs]
  times.forEach((time, i) => {
    memory.u64(at + 72 + i * 16, seconds(time))
    memory.u32(at + 80 + i * 16, Number(fraction(time)))
  })
}

/** STATX_BASIC_STATS and STATX_BTIME. */
const STATX_HAS = 0xfff

/**
 * `struct statx`, 256 bytes: mask 0, blksize 4, nlink 16, uid 20, gid 24, mode 28, ino 32, size 40, blocks 48, four
 * `{ i64 sec; u32 nsec }` of 16 bytes from 64 (atime, btime, ctime, mtime), rdev major 128, minor 132, dev major 136, minor 140.
 */
export function writeStatx (memory: GuestMemory, at: number, stat: FullFilestat, types: bigint): void {
  memory.bytes(at, 256).fill(0)
  memory.u32(at, STATX_HAS)
  memory.u32(at + 4, BLOCK_SIZE)
  memory.u32(at + 16, Number(stat.nlink ?? 1n))
  memory.u32(at + 20, owner(stat))
  memory.u32(at + 24, group(stat))
  memory.u32(at + 28, formatOf(stat.filetype, types) | modeOf(stat))
  memory.u64(at + 32, stat.ino)
  memory.u64(at + 40, shownSize(stat))
  memory.u64(at + 48, blocks(stat))
  const times = [stat.atimNs ?? stat.mtimNs, stat.btimNs ?? stat.mtimNs, stat.ctimNs ?? stat.mtimNs, stat.mtimNs]
  times.forEach((time, i) => {
    memory.u64(at + 64 + i * 16, seconds(time))
    memory.u32(at + 72 + i * 16, Number(fraction(time)))
  })
  const rdev = Number(stat.rdev ?? 0n)
  memory.u32(at + 128, rdev >> 8)
  memory.u32(at + 132, rdev & 0xff)
  const dev = Number(stat.dev ?? 0n)
  memory.u32(at + 136, dev >> 8)
  memory.u32(at + 140, dev & 0xff)
}
