// The limits that act: processor time (SIGXCPU at the next call, SIGKILL past the hard limit), the size of a file, and
// the number of descriptors. The rest are kept and answered.

import { E, fail } from '../errno.js'
import { deliver, SIGKILL } from '../signals.js'
import type { KernelProcess } from '../process.js'
import type { Call, Kernel, Thread } from '../types.js'
import { RLIMIT, UNLIMITED } from './attributes.js'

export const SIGXCPU = 24
export const SIGXFSZ = 25

/** Reads what the program has used of the processor, and acts on RLIMIT_CPU. */
export function chargeTime (kernel: Kernel, thread: Thread): void {
  const { attributes, cpu } = thread.process as KernelProcess
  attributes.cpuMs = cpu.total()
  const { soft, hard } = attributes.limits[RLIMIT.CPU]!
  if (soft === UNLIMITED) return
  const seconds = Math.floor(attributes.cpuMs / 1000)
  if (hard !== UNLIMITED && BigInt(seconds) >= hard) deliver(kernel, thread.process, SIGKILL)
  else if (BigInt(seconds) >= soft && seconds > attributes.cpuWarned) {
    attributes.cpuWarned = seconds
    deliver(kernel, thread.process, SIGXCPU)
  }
}

/** How many bytes a write at `offset` may still make under RLIMIT_FSIZE; past the limit, SIGXFSZ and EFBIG. */
export function fileRoom (call: Call, offset: number, length: number): number {
  const { soft } = (call.process as KernelProcess).attributes.limits[RLIMIT.FSIZE]!
  if (soft === UNLIMITED || length === 0 || BigInt(offset) + BigInt(length) <= soft) return length
  if (BigInt(offset) < soft) return Number(soft) - offset
  deliver(call.kernel, call.process, SIGXFSZ)
  throw fail(E.FBIG)
}
