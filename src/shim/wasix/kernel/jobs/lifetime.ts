// What a process's end does to the others: who adopts its children, which are told, which groups are left orphaned,
// and when the family itself is over.

import { KernelProcess } from '../process.js'
import { deliver, SIGCHLD } from '../signals.js'
import { ttysOf } from '../pty/control.js'
import type { Kernel, Process } from '../types.js'
import { jobOf, living, tellOrphans } from './groups.js'
import { leaderEnded } from './tty.js'

/** The nearest living ancestor that asked to adopt orphans (PR_SET_CHILD_SUBREAPER). */
function reaperOf (process: Process): Process | undefined {
  for (let up = process.parent; up !== undefined; up = up.parent) {
    if (up.status === undefined && (up as KernelProcess).attributes.subreaper) return up
  }
  return undefined
}

/** Moves or drops the children of a process that ended; answers what is left to tell once its parent has heard. */
export function parentGone (kernel: Kernel, gone: KernelProcess): () => void {
  const reaper = reaperOf(gone)
  const children = [...gone.children]
  gone.children.clear()
  for (const child of children) {
    child.parent = reaper
    if (reaper !== undefined) reaper.children.add(child)
    else {
      jobOf(child).orphaned = true
      if (child.status !== undefined) kernel.collect(child)
    }
  }
  return () => {
    for (const child of children) {
      const signal = (child as KernelProcess).attributes.parentDeathSignal
      if (signal !== 0) deliver(kernel, child, signal)
    }
    if (reaper !== undefined && children.some((child) => child.status !== undefined)) {
      ;(reaper as KernelProcess).changed()
      deliver(kernel, reaper, SIGCHLD)
    }
    for (const tty of ttysOf(kernel)) leaderEnded(kernel, tty, gone)
    tellOrphans(kernel, [jobOf(gone).pgid, ...children.map((child) => jobOf(child).pgid)])
  }
}

export const hasOthers = (kernel: Kernel): boolean => living(kernel).length > 0

/** Once the first program has ended: nothing that made a session of its own is still running. */
export function familyIsOver (kernel: Kernel, first: Process): boolean {
  return living(kernel).every((process) => jobOf(process).sid === jobOf(first).sid)
}
