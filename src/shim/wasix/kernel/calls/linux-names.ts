// The one number that is not Linux's: a line of the program's `syslog` that no program listens for at /dev/log, printed to
// the page's console so that it is not lost. The number is above the ones Linux's table uses.

import type { LinuxCalls } from './linux.js'

export const PRINT = 0x4f01
/** The longest line taken; `syslog` cuts its own at 1024. */
const LINE_BYTES = 4096
/** `syslog`'s severities, from emergency (0) to debug (7), as the console's levels. */
const LEVELS = ['error', 'error', 'error', 'error', 'warn', 'info', 'info', 'debug'] as const

const decoder = new TextDecoder()

export const linuxNames: LinuxCalls = {
  [PRINT]: (call, at, length, severity) => {
    // A copy: a decoder refuses a view of shared memory.
    const bytes = call.memory.bytes(Number(at), Math.min(Number(length), LINE_BYTES)).slice()
    console[LEVELS[Number(severity) & 7] ?? 'info'](`${call.process.program.path}: ${decoder.decode(bytes)}`)
    return 0
  }
}
