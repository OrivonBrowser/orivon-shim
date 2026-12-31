// Stopping and going on. A stopped process gets no answer to its calls until SIGCONT: the answers, and the signals that
// came meanwhile, wait in `job.held`. A thread that only computes stops at its next call.

import type { Kernel, Process } from '../types.js'
import { isOrphanedGroup, jobOf } from './groups.js'
import { bit, type Job, SIGCHLD, SIGCONT, SIGSTOP } from './state.js'
import { STOP_TAKES_MS } from '../limits.js'
import { deliver } from '../signals.js'
import { CLD_CONTINUED, CLD_STOPPED } from '../signal-state.js'
import { ttysOf } from '../pty/control.js'

function tellParent (kernel: Kernel, process: Process, code: number, signal: number): void {
  const parent = process.parent
  if (parent === undefined || parent.status !== undefined) return
  ;(parent as Process & { changed: () => void }).changed()
  if (!jobOf(parent).signals.noChildStop) deliver(kernel, parent, SIGCHLD, undefined, true,
    { signal: SIGCHLD, code, pid: process.pid, uid: process.credentials.uid, value: signal })
}

export function stop (kernel: Kernel, process: Process, signal: number): void {
  const job = jobOf(process)
  if (process.status !== undefined || job.stopped !== 0) return
  // Nobody could continue a group that no shell watches, so the terminal's stop signals do nothing to it.
  if (signal !== SIGSTOP && isOrphanedGroup(kernel, job.pgid)) return
  job.stopped = signal
  job.stoppedAt = performance.now()
  job.stopReport = signal
  job.continueReport = false
  tellParent(kernel, process, CLD_STOPPED, signal)
}

/**
 * Whether a stop has taken hold. On Linux a process told to stop does so when it next runs, and a signal that ends it and comes
 * before that still does; one that comes after waits for SIGCONT. Here nothing shows that moment, so it is when a parent has
 * read of the stop, or some milliseconds after it.
 */
export function hasStopped (job: Job): boolean {
  return job.stopped !== 0 && (job.stopReport === 0 || performance.now() - job.stoppedAt >= STOP_TAKES_MS)
}

/** SIGCONT's own action, whatever the program does with the signal. */
export function resume (kernel: Kernel, process: Process): void {
  const job = jobOf(process)
  if (process.status !== undefined || job.stopped === 0) return
  job.stopped = 0
  job.stopReport = 0
  job.continueReport = true
  job.continuedAt = performance.now()
  // As Linux takes what waits: the lowest number first.
  const waiting = job.waiting.splice(0).sort((a, b) => a.signal - b.signal)
  const held = job.held.splice(0)
  tellParent(kernel, process, CLD_CONTINUED, SIGCONT)
  ;(process as Process & { changed: () => void }).changed()
  for (const one of waiting) deliver(kernel, process, one.signal, one.thread, one.endsUnheard, one)
  for (const work of held) work()
  for (const tty of ttysOf(kernel)) tty.changed()
}

// The library tells these of the signals below 32 alone: a bit for a higher one would be another signal's.
const inMask = (mask: number, signal: number): boolean => signal < 32 && (mask & bit(signal)) !== 0
export const isHandled = (process: Process, signal: number): boolean => inMask(jobOf(process).signals.handled, signal)
export const isIgnored = (process: Process, signal: number): boolean => inMask(jobOf(process).signals.ignored, signal)
export const isBlocked = (process: Process, signal: number): boolean => inMask(jobOf(process).signals.blocked, signal)
export { SIGCONT }

/** A spawned program starts as after an exec: nothing handled, and ignored what the spawn says. */
export function spawnedSignals (child: Process, ignored: ReadonlySet<number>): void {
  let bits = 0
  for (const signal of ignored) if (signal < 32) bits |= bit(signal)
  Object.assign(jobOf(child).signals, { ignored: bits, handled: 0, noChildStop: false, saysAfterVfork: false, ownVforkActions: false })
}

/** What the program that comes next starts with ignored: what the C library last reported, or what this one started with. */
export function ignoredNow (process: Process): Set<number> {
  const now = new Set(process.signals.ignored)
  const { told, ignored } = jobOf(process).signals
  if (!told) return now
  for (let signal = 1; signal < 32; signal++) {
    if ((ignored & bit(signal)) !== 0) now.add(signal)
    else now.delete(signal)
  }
  return now
}

/** Keeps `work` for when the process goes on, and answers true, while it is stopped. */
export function heldWhileStopped (process: Process, work: () => void): boolean {
  const job = jobOf(process)
  if (job.stopped === 0) return false
  job.held.push(work)
  return true
}
