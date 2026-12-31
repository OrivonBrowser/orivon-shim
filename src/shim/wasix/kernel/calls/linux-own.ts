// The numbers of the call that are Orivon's own and not Linux's: from a million up, where Linux has none.

import { E } from '../errno.js'
import type { LinuxCalls } from './linux.js'

/** What the host has beside `syscall`, a bit for each thing. README.md holds the table of these numbers, and
 *  tests/own-bits.test.ts holds the two together. A bit is never used again for something else. */
export const OWN_BITS = {
  /** guest/local/intl.ts */
  intl: 1,
  /** guest/local/preempt.ts */
  preempt: 2,
  /** `dl_modules`, `dl_address` and `dl_next`: guest/local/modules.ts */
  libraries: 4,
  /** `code_slots`, `code_fill` and `code_install`: guest/local/code.ts */
  code: 8,
  /** `code_keep`, and imports from "x": guest/local/code.ts */
  codeKept: 16,
  /** The calls 10025 to 10029: the host follows the files a program maps in its own memory (shared/followed.ts). */
  mappedFiles: 32,
  /** 10200, a file the site ships read whole by its path: guest/local/shipped.ts */
  wholeFiles: 64,
  /** `dl_close`, which lets go of a library: guest/local/modules.ts */
  unloads: 128,
  /** `context_rest`, which gives back stacks no context runs on: guest/local/contexts.ts */
  stacksRest: 256
} as const

const HAS = Object.values(OWN_BITS).reduce((all, bit) => all | bit, 0)

export const linuxOwn: LinuxCalls = {
  /** Answered by the thread where the site ships files: a program that is told ENOSYS asks no more. */
  10_200: () => -E.NOSYS,
  /**
   * Which of these this host has. A program that imports a function starts on a host without it too, where calling it would
   * end the program: it asks here first, and a host older than a function answers ENOSYS or no bit.
   */
  1_000_000: () => HAS
}
