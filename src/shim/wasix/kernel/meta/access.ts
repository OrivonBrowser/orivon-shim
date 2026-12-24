// What a mode allows. A program is one ordinary user (user.ts), who owns every file of the site and of the memory mounts,
// so the owner bits decide; what root owns (devices, the system's folders) is decided by the last three.

import { USER } from '../../../user.js'
import { Filetypes, type FullFilestat } from '../vfs/filestat.js'

/** `access`'s bits, which are a mode's three. */
export const MAY = { EXEC: 1, WRITE: 2, READ: 4 } as const

/** The mode a file of this type has where none was set. */
export function usualMode (filetype: number): number {
  switch (filetype) {
    case Filetypes.DIRECTORY: return 0o755
    case Filetypes.SYMBOLIC_LINK: return 0o777
    case Filetypes.REGULAR_FILE: return 0o644
    case Filetypes.SOCKET: return 0o777
    case Filetypes.CHARACTER_DEVICE: return 0o620
    // A pipe, which preview1 has no type for.
    default: return 0o600
  }
}

export const modeOf = (stat: Pick<FullFilestat, 'mode' | 'filetype'>): number => stat.mode ?? usualMode(stat.filetype)

export function allows (stat: Pick<FullFilestat, 'mode' | 'filetype' | 'uid'>, wanted: number): boolean {
  const mode = modeOf(stat)
  const bits = (stat.uid ?? USER.uid) === USER.uid ? mode >> 6 : mode
  return (wanted & ~bits & 7) === 0
}
