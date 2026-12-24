// The numbers of the call that are Orivon's own and not Linux's: from a million up, where Linux has none.

import type { LinuxCalls } from './linux.js'

/** What the module `orivon_32v1` has beside `syscall`, a bit for each function: 2 is `preempt`
 *  (guest/local/preempt.ts), 4 the three `dl_` ones (guest/local/modules.ts). */
const FUNCTIONS = 2 | 4

export const linuxOwn: LinuxCalls = {
  /**
   * Which functions of the module this host answers. A program that imports one starts on a host without it too, where
   * calling it would end the program: it asks here first, and a host older than a function answers ENOSYS or no bit.
   */
  1_000_000: () => FUNCTIONS
}
