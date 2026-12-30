// preview1's `filestat`, with every field a program may read.

import { type Filestat, type GuestMemory, unsigned } from '../../../wasi/memory.js'

export interface FullFilestat extends Filestat {
  readonly dev?: bigint
  readonly atimNs?: bigint
  readonly ctimNs?: bigint
  /** When it was made; `mtimNs` where not kept. */
  readonly btimNs?: bigint
  /** The permission bits, set-id and sticky included; the usual ones for its type where not given. */
  readonly mode?: number
  /** 0 for what root owns, the files the site serves among them; the program's user where not given. */
  readonly uid?: number
  /** The group, where it is not the owner's. */
  readonly gid?: number
  readonly rdev?: bigint
  /** The bytes, of a file the kernel holds whole: the same array each time, so what was compiled from it is found again. */
  readonly whole?: () => Uint8Array
}

export const Filetypes = { CHARACTER_DEVICE: 2, DIRECTORY: 3, REGULAR_FILE: 4, SOCKET: 6, SYMBOLIC_LINK: 7 } as const
/** The device number of the site's files; devices are 0. */
export const FILES_DEVICE = 1n
/** /proc is a file system of its own, as each made-up tree is. */
export const PROC_DEVICE = 102n

/** A folder is one block of 4096 on the disks programs know; /proc's say 0, as on Linux. */
export function shownSize (stat: FullFilestat): bigint {
  return stat.filetype === Filetypes.DIRECTORY && stat.dev !== PROC_DEVICE ? 4096n : stat.size
}

export function writeFilestat (memory: GuestMemory, ptr: number, stat: FullFilestat): void {
  const at = unsigned(ptr)
  memory.bytes(at, 64).fill(0)
  memory.u64(at, stat.dev ?? 0n)
  memory.u64(at + 8, stat.ino)
  memory.u8(at + 16, stat.filetype)
  memory.u64(at + 24, stat.nlink ?? 1n)
  memory.u64(at + 32, shownSize(stat))
  memory.u64(at + 40, stat.atimNs ?? stat.mtimNs)
  memory.u64(at + 48, stat.mtimNs)
  memory.u64(at + 56, stat.ctimNs ?? stat.mtimNs)
}
