// Which programs get the checks of preempt-checks.ts without being asked: those that can arm a timer, whose signal must
// reach a loop that makes no call (PHP's time limit, Python's `signal.alarm`, Perl's `alarm`). One linked statically says
// so by the export its library brings along with `setitimer` and `timer_create`. One linked to load libraries holds the
// whole library, so there its own code is read for a call of one of them; a timer armed only by a loaded library is not
// seen.

import { callsAny } from './calls-any.js'
import type { ModuleInfo } from './module-info.js'
import { Unknown } from './wasm-code.js'

export const TIMER_MARKER = '__orivon_timers'
const ARMING = new Set(['setitimer', 'alarm', 'ualarm', 'timer_create'])

export function armsTimers (bytes: Uint8Array, info: ModuleInfo): boolean {
  if (info.dynamic === undefined) return info.exports.some((entry) => entry.name === TIMER_MARKER)
  const targets = new Set(info.exports.filter((entry) => entry.kind === 'function' && ARMING.has(entry.name)).map((entry) => entry.index))
  try {
    // The library's own `alarm` calls `setitimer`: only the program's calls count.
    return callsAny(bytes, targets, targets)
  } catch (error) {
    if (error instanceof Unknown) return false
    throw error
  }
}
