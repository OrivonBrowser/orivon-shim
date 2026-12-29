// The one number that is not Linux's: a line of the program's `syslog` that no program listens for at /dev/log, printed to
// the page's console so that it is not lost. The C library says there too what it does otherwise than Linux, in lines that
// begin with `orivon: `, and never on a descriptor of the program's. The number is above the ones Linux's table uses.

import type { LinuxCalls } from './linux.js'
import type { Kernel } from '../types.js'

export const PRINT = 0x4f01
/** The longest line taken; `syslog` cuts its own at 1024. */
const LINE_BYTES = 4096
/** `syslog`'s severities, from emergency (0) to debug (7), as the console's levels. */
const LEVELS = ['error', 'error', 'error', 'error', 'warn', 'info', 'info', 'debug'] as const

const decoder = new TextDecoder()

/** What the C library has said of the programs of a family: a shell may start one of them a thousand times. */
const said = new WeakMap<Kernel, Set<string>>()
const MOST_SAID = 1000

function isRepeated (kernel: Kernel, line: string): boolean {
  const lines = said.get(kernel) ?? new Set<string>()
  said.set(kernel, lines)
  if (lines.has(line)) return true
  if (lines.size < MOST_SAID) lines.add(line)
  return false
}

export const linuxNames: LinuxCalls = {
  [PRINT]: (call, at, length, severity) => {
    // A copy: a decoder refuses a view of shared memory.
    const bytes = call.memory.bytes(Number(at), Math.min(Number(length), LINE_BYTES)).slice()
    const text = decoder.decode(bytes)
    const line = `${call.process.program.path}: ${text}`
    if (text.startsWith('orivon: ') && isRepeated(call.kernel, line)) return 0
    console[LEVELS[Number(severity) & 7] ?? 'info'](line)
    return 0
  }
}
