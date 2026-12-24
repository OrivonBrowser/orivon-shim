// Who may use an object other processes can name: the owner, group and mode each one carries, checked as Linux checks
// them for an ordinary user. The user is never root unless the site says so, and then everything is allowed.

import { E, refuse } from '../errno.js'
import type { Process } from '../types.js'

export const READ = 0o4
export const WRITE = 0o2

export interface Owned {
  uid: number
  gid: number
  readonly cuid: number
  readonly cgid: number
  mode: number
}

export function ownedBy (process: Process, mode: number): Owned {
  const { euid, egid } = process.credentials
  return { uid: euid, gid: egid, cuid: euid, cgid: egid, mode: mode & 0o777 }
}

export function may (process: Process, owned: Owned, want: number): boolean {
  const { euid, egid, groups } = process.credentials
  if (euid === 0) return true
  const inGroup = [owned.gid, owned.cgid].some((gid) => gid === egid || groups.includes(gid))
  const shift = euid === owned.uid || euid === owned.cuid ? 6 : inGroup ? 3 : 0
  return ((owned.mode >> shift) & want) === want
}

export function need (process: Process, owned: Owned, want: number): void {
  if (!may(process, owned, want)) refuse(E.ACCES)
}

/** What `IPC_SET` and `IPC_RMID` ask: the owner or the creator. */
export function needOwner (process: Process, owned: Owned): void {
  const { euid } = process.credentials
  if (euid !== 0 && euid !== owned.uid && euid !== owned.cuid) refuse(E.PERM)
}
