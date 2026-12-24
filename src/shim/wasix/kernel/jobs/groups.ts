// Sessions and process groups, as POSIX has them: who is in which, who may move where, and when a group is orphaned.

import { KernelProcess } from '../process.js'
import { E, fail } from '../errno.js'
import type { Kernel, Process } from '../types.js'
import type { SignalInfo } from '../signal-state.js'
import { deliver } from '../signals.js'
import { SIGCONT, SIGHUP } from './state.js'

export const jobOf = (process: Process): KernelProcess['job'] => (process as KernelProcess).job

/** What `getppid` answers of `process`: 1 once its parent is gone, and for the program the site started the page's number, 0 where it gave none. */
export function parentPidOf (kernel: Kernel, process: Process): number {
  return process.parent?.pid ?? (jobOf(process).orphaned ? 1 : kernel.options.parentPid ?? 0)
}

export function living (kernel: Kernel): Process[] {
  return [...kernel.processes.values()].filter((process) => process.status === undefined)
}

export function membersOfGroup (kernel: Kernel, pgid: number): Process[] {
  return living(kernel).filter((process) => jobOf(process).pgid === pgid)
}

/** Linux has a process 1, another user's, which a program may ask about and may not touch. */
export const absent = (pid: number): 'PERM' | 'SRCH' => pid === 1 ? 'PERM' : 'SRCH'

/** A process asked about by number: 0 is the caller. A number that is not there is ESRCH. */
export function processNamed (kernel: Kernel, caller: Process, pid: number): Process {
  const found = pid === 0 ? caller : kernel.processes.get(pid)
  if (found === undefined) throw fail(E.SRCH)
  return found
}

/**
 * The group or session of a process asked about by number. The page or child that started the program is no process of
 * the family's, and Linux has one: it is taken to lead a group and a session of its own.
 */
export function jobNumberOf (kernel: Kernel, caller: Process, pid: number, which: 'pgid' | 'sid'): number {
  if (pid !== 0 && pid === kernel.options.parentPid && !kernel.processes.has(pid)) return pid
  return jobOf(processNamed(kernel, caller, pid))[which]
}

export function setsid (kernel: Kernel, process: Process): number {
  if (membersOfGroup(kernel, process.pid).length > 0) throw fail(E.PERM)
  const job = jobOf(process)
  job.sid = process.pid
  job.pgid = process.pid
  return process.pid
}

export function setpgid (kernel: Kernel, caller: Process, pid: number, pgid: number): void {
  if (pgid < 0) throw fail(E.INVAL)
  const target = processNamed(kernel, caller, pid)
  if (target !== caller && target.parent !== caller) throw fail(E.SRCH)
  const job = jobOf(target)
  if (target !== caller && job.sid !== jobOf(caller).sid) throw fail(E.PERM)
  if (target !== caller && job.execed) throw fail(E.ACCES)
  if (job.sid === target.pid) throw fail(E.PERM)
  const wanted = pgid === 0 ? target.pid : pgid
  // A group lasts while one of its members is unwaited, so the next part of a pipeline joins a first part that has ended.
  if (wanted !== target.pid && ![...kernel.processes.values()].some((member) => jobOf(member).pgid === wanted && jobOf(member).sid === job.sid)) throw fail(E.PERM)
  job.pgid = wanted
}

/** A group is orphaned when no member has a parent in the same session but outside the group. */
export function isOrphanedGroup (kernel: Kernel, pgid: number): boolean {
  return !membersOfGroup(kernel, pgid).some((member) => {
    const parent = member.parent
    // The program the site started has the site as its parent, as a shell is a command's.
    if (parent === undefined && !jobOf(member).orphaned) return true
    if (parent === undefined || parent.status !== undefined) return false
    const own = jobOf(parent)
    return own.pgid !== pgid && own.sid === jobOf(member).sid
  })
}

/** After `gone` ended: a group it left orphaned that holds a stopped process is sent SIGHUP and SIGCONT. */
export function tellOrphans (kernel: Kernel, groups: Iterable<number>): void {
  for (const pgid of new Set(groups)) {
    const members = membersOfGroup(kernel, pgid)
    if (!members.some((member) => jobOf(member).stopped !== 0) || !isOrphanedGroup(kernel, pgid)) continue
    for (const member of members) deliver(kernel, member, SIGHUP)
    for (const member of members) deliver(kernel, member, SIGCONT)
  }
}

/** Signals each process of a group; answers false when the group has none. The caller comes last, since it may end. */
export function signalGroup (kernel: Kernel, pgid: number, signal: number, caller?: Process, source?: SignalInfo): boolean {
  const members = membersOfGroup(kernel, pgid)
  if (members.length === 0) return false
  members.sort((one, other) => Number(one === caller) - Number(other === caller))
  for (const member of members) deliver(kernel, member, signal, undefined, true, source)
  return true
}
