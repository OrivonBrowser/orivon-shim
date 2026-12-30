// The limits that act: processor time (SIGXCPU at the soft limit, SIGKILL past the hard one), the size of a file, and
// the number of descriptors. The rest are kept and answered.

import { E, fail } from '../errno.js'
import { deliver, SIGKILL } from '../signals.js'
import type { KernelProcess } from '../process.js'
import type { Call, Kernel, Process } from '../types.js'
import { RLIMIT, UNLIMITED } from './attributes.js'

export const SIGXCPU = 24
export const SIGXFSZ = 25

/** Reads what the program has used of the processor, and acts on RLIMIT_CPU. */
export function chargeTime (kernel: Kernel, process: Process): void {
  const { attributes, cpu } = process as KernelProcess
  const { soft, hard } = attributes.limits[RLIMIT.CPU]!
  if (soft === UNLIMITED) return
  attributes.cpuMs = cpu.total()
  const seconds = Math.floor(attributes.cpuMs / 1000)
  if (hard !== UNLIMITED && BigInt(seconds) >= hard) deliver(kernel, process, SIGKILL)
  else if (BigInt(seconds) >= soft && seconds > attributes.cpuWarned) {
    attributes.cpuWarned = seconds
    deliver(kernel, process, SIGXCPU)
  }
}

/** How often a program with a limit on processor time is looked at while it makes no call. */
const CPU_LOOK_MS = 200
const watched = new WeakSet<Process>()

/**
 * A program that only computes makes no call, so a limit on processor time is also looked at from time to time, from
 * when it is set until the program ends or the limit is lifted.
 */
export function watchTime (kernel: Kernel, process: Process): void {
  const limited = (): boolean => process.status === undefined && (process as KernelProcess).attributes.limits[RLIMIT.CPU]!.soft !== UNLIMITED
  if (watched.has(process) || !limited()) return
  watched.add(process)
  const look = setInterval(() => {
    if (limited()) { chargeTime(kernel, process); return }
    clearInterval(look)
    watched.delete(process)
  }, CPU_LOOK_MS)
}

/** How many bytes a write at `offset` may still make under RLIMIT_FSIZE; past the limit, SIGXFSZ and EFBIG. */
export function fileRoom (call: Call, offset: number, length: number): number {
  const { soft } = (call.process as KernelProcess).attributes.limits[RLIMIT.FSIZE]!
  if (soft === UNLIMITED || length === 0 || BigInt(offset) + BigInt(length) <= soft) return length
  if (BigInt(offset) < soft) return Number(soft) - offset
  deliver(call.kernel, call.process, SIGXFSZ)
  throw fail(E.FBIG)
}
