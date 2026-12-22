// What fd_fdstat_set_rights does: a descriptor's rights can be narrowed and never widened again, and a call that needs
// a right the program gave up fails NOTCAPABLE, as preview 1 says. The broker stays the boundary: rights only take calls away from the program
// that asked for it, so nothing is refused until it has.

import type { FdEntry, Rights as Narrowed } from '../fds.js'
import { DIRECTORY_INHERITING, DIRECTORY_RIGHTS, STDIO_RIGHTS, fileRights } from './flags.js'

export function denies (entry: Narrowed | undefined, right: bigint): boolean {
  return entry?.rights !== undefined && (entry.rights & right) === 0n
}

/** What fd_fdstat_get reports, and what a narrowing is measured against. */
export function currentRights (entry: FdEntry): { base: bigint, inheriting: bigint } {
  if (entry.rights !== undefined) return { base: entry.rights, inheriting: entry.inheriting ?? 0n }
  if (entry.kind === 'directory') return { base: DIRECTORY_RIGHTS, inheriting: DIRECTORY_INHERITING }
  if (entry.kind === 'file') return { base: fileRights(entry.readable, entry.writable), inheriting: 0n }
  return { base: STDIO_RIGHTS, inheriting: 0n }
}
