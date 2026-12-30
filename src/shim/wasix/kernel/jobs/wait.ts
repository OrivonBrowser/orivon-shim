// `wait4` and `waitid`: which children a question names, and what each has to report: an end, a stop or going on.

import type { KernelProcess } from '../process.js'
import { E, fail } from '../errno.js'
import { CONTINUE_OUTLIVES_MS } from '../limits.js'
import type { Call, Process } from '../types.js'
import { RLIMIT } from './attributes.js'
import { jobOf } from './groups.js'
import { SIGCONT } from './state.js'

export const WNOHANG = 1
export const WUNTRACED = 2
export const WEXITED = 4
export const WCONTINUED = 8
export const WNOWAIT = 0x1000000

export type Which = (child: Process) => boolean

export interface Report {
  readonly child: Process
  readonly kind: 'exited' | 'killed' | 'stopped' | 'continued'
  /** The exit code, or the signal. */
  readonly value: number
  /** Killed by a signal that dumps core, with a limit that allows a core file. No file is written. */
  readonly dumped?: boolean
}

/** QUIT, ILL, TRAP, ABRT, BUS, FPE, SEGV, XCPU, XFSZ and SYS: what Linux dumps core for. */
const CORE_SIGNALS: ReadonlySet<number> = new Set([3, 4, 5, 6, 7, 8, 11, 24, 25, 31])

export const dumpsCore = (process: Process, signal: number): boolean =>
  CORE_SIGNALS.has(signal) && (process as KernelProcess).attributes.limits[RLIMIT.CORE]!.soft > 0n

function reportOf (child: Process, options: number): Report | undefined {
  const { status } = child
  const job = jobOf(child)
  const continued: Report | undefined = (options & WCONTINUED) !== 0 && job.continueReport ? { child, kind: 'continued', value: SIGCONT } : undefined
  if (status !== undefined) {
    if (continued !== undefined && performance.now() - job.continuedAt < CONTINUE_OUTLIVES_MS) return continued
    if ((child as KernelProcess).settling) return undefined
    if ((options & WEXITED) === 0) return undefined
    return 'signal' in status ? { child, kind: 'killed', value: status.signal, dumped: dumpsCore(child, status.signal) } : { child, kind: 'exited', value: status.code & 0xff }
  }
  if ((options & WUNTRACED) !== 0 && job.stopReport !== 0) return { child, kind: 'stopped', value: job.stopReport }
  return continued
}

/** Waits for a report of a child `which` accepts, taking it unless WNOWAIT. Undefined with WNOHANG and none ready. */
export async function waitForChild (call: Call, which: Which, options: number): Promise<Report | undefined> {
  const { process } = call
  const look = (): Report | 'none' | undefined => {
    // As Linux: a child that has ended is nothing to wait for where no end is asked about.
    const children = [...process.children].filter((child) => which(child) && ((options & WEXITED) !== 0 || child.status === undefined))
    if (children.length === 0) return 'none'
    for (const child of children) {
      const report = reportOf(child, options)
      if (report === undefined) continue
      if ((options & WNOWAIT) === 0) take(call, report)
      // A parent that has heard of a stop knows it has taken hold, whether or not it takes the report.
      else if (report.kind === 'stopped') jobOf(child).stoppedAt = -Infinity
      return report
    }
    return undefined
  }
  let found = look()
  if (found === undefined && (options & WNOHANG) !== 0) return undefined
  if (found === undefined) {
    try {
      found = await call.wait([process as KernelProcess], look)
    } catch (error) {
      // A child that ended as its SIGCHLD arrived is collected, as Linux does, rather than answered with EINTR.
      found = look()
      if (found === undefined) throw error
    }
  }
  if (found === 'none' || found === undefined) throw fail(E.CHILD)
  return found
}

function take (call: Call, { child, kind }: Report): void {
  const job = jobOf(child)
  if (kind === 'stopped') job.stopReport = 0
  else if (kind === 'continued') job.continueReport = false
  else {
    // What it used is its parent's children's use from now on.
    const mine = (call.process as KernelProcess).attributes
    const theirs = (child as KernelProcess).attributes
    mine.childCpuMs += theirs.cpuMs + theirs.childCpuMs
    mine.childMaxKb = Math.max(mine.childMaxKb, theirs.childMaxKb)
    call.kernel.collect(child)
  }
}
