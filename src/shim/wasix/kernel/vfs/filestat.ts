// preview1's `filestat`, with every field a program may read.

import { type Filestat, type GuestMemory, unsigned } from '../../../wasi/memory.js'

export interface FullFilestat extends Filestat {
  readonly dev?: bigint
  readonly nlink?: bigint
  readonly atimNs?: bigint
  readonly ctimNs?: bigint
}

export const Filetypes = { CHARACTER_DEVICE: 2, DIRECTORY: 3, REGULAR_FILE: 4, SYMBOLIC_LINK: 7 } as const
/** The device number of the site's files; devices are 0. */
export const FILES_DEVICE = 1n

export function writeFilestat (memory: GuestMemory, ptr: number, stat: FullFilestat): void {
  const at = unsigned(ptr)
  memory.bytes(at, 64).fill(0)
  memory.u64(at, stat.dev ?? 0n)
  memory.u64(at + 8, stat.ino)
  memory.u8(at + 16, stat.filetype)
  memory.u64(at + 24, stat.nlink ?? 1n)
  memory.u64(at + 32, stat.size)
  memory.u64(at + 40, stat.atimNs ?? stat.mtimNs)
  memory.u64(at + 48, stat.mtimNs)
  memory.u64(at + 56, stat.ctimNs ?? stat.mtimNs)
}
