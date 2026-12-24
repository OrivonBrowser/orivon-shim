import { vi } from 'vitest'
import { USER } from '../../../user.js'

/** Where the tests run as root, answers as an ordinary user, so that uid 0 is another user to a child. Undone by `vi.restoreAllMocks`. */
export function asOrdinaryUser (): void {
  if (process.getuid?.() !== 0) return
  vi.spyOn(process as { getuid: () => number }, 'getuid').mockReturnValue(USER.uid)
  vi.spyOn(process as { getgid: () => number }, 'getgid').mockReturnValue(USER.gid)
}
