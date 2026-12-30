// The job-control side of a terminal: whose controlling terminal it is, which group is in front, the signals its
// keys send there, and what a process behind gets when it reads or writes.

import { E, fail } from '../errno.js'
import type { Tty } from '../pty/tty.js'
import { controllingOf } from '../pty/control.js'
import type { Call, Kernel, Process } from '../types.js'
import { jobOf, membersOfGroup, isOrphanedGroup, signalGroup } from './groups.js'
import { SIGCONT, SIGHUP, SIGTTIN, SIGTTOU } from './state.js'
import { isBlocked, isIgnored } from './stop.js'

export const TIOCSCTTY = 0x540e
export const TIOCGPGRP = 0x540f
export const TIOCSPGRP = 0x5410
export const TIOCNOTTY = 0x5422
export const TIOCGSID = 0x5429

/** Whether this terminal is the process's controlling terminal. */
export const controls = (tty: Tty, process: Process): boolean => tty.session === jobOf(process).sid

const behind = (tty: Tty, process: Process): boolean => controls(tty, process) && jobOf(process).pgid !== tty.foreground

/** A read from behind: SIGTTIN, or EIO where that could stop nobody. */
export function checkRead (kernel: Kernel, tty: Tty, process: Process): boolean {
  if (jobOf(process).stopped !== 0) return false
  if (!behind(tty, process)) return true
  const { pgid } = jobOf(process)
  if (isIgnored(process, SIGTTIN) || isBlocked(process, SIGTTIN) || isOrphanedGroup(kernel, pgid)) throw fail(E.IO)
  signalGroup(kernel, pgid, SIGTTIN, process)
  return false
}

/** Changing the terminal from behind (`always`), or writing to it with TOSTOP: SIGTTOU unless it is ignored or blocked. */
export function checkChange (kernel: Kernel, tty: Tty, process: Process): boolean {
  if (!behind(tty, process) || isIgnored(process, SIGTTOU) || isBlocked(process, SIGTTOU)) return true
  const { pgid } = jobOf(process)
  if (isOrphanedGroup(kernel, pgid)) throw fail(E.IO)
  signalGroup(kernel, pgid, SIGTTOU, process)
  return false
}

export function setForeground (kernel: Kernel, tty: Tty, caller: Process, pgid: number): void {
  if (!controls(tty, caller)) throw fail(E.NOTTY)
  if (pgid <= 0) throw fail(E.INVAL)
  const members = membersOfGroup(kernel, pgid)
  if (members.length === 0) throw fail(E.SRCH)
  if (members.some((member) => jobOf(member).sid !== tty.session)) throw fail(E.PERM)
  tty.foreground = pgid
  tty.changed()
}

/**
 * `ioctl` on a terminal; undefined for a request that is not about jobs. The master end of a pseudo terminal may ask and
 * set what the program's end has, whatever controls it.
 */
export function jobIoctl (call: Call, tty: Tty, request: number, argument: number, master = false): number | undefined {
  const { kernel, process, memory } = call
  const job = jobOf(process)
  switch (request) {
    case TIOCGPGRP:
    case TIOCGSID:
      if (!master && !controls(tty, process)) throw fail(E.NOTTY)
      memory.u32(argument, request === TIOCGSID ? tty.session : tty.foreground)
      return 0
    case TIOCSPGRP:
      if (master) {
        const group = memory.readU32(argument) | 0
        if (group < 0) throw fail(E.INVAL)
        tty.foreground = group
        return 0
      }
      // Held until the signal has been dealt with: the program then asks again.
      if (!checkChange(kernel, tty, process)) throw fail(E.INTR)
      setForeground(kernel, tty, process, memory.readU32(argument) | 0)
      return 0
    case TIOCSCTTY:
      if (job.sid !== process.pid) throw fail(E.PERM)
      if (tty.session === process.pid) return 0
      // A session has one terminal, and taking another session's away needs a privilege.
      if (controllingOf(kernel, process) !== undefined) throw fail(E.PERM)
      if (membersOfSession(kernel, tty.session) > 0) throw fail(E.PERM)
      tty.session = process.pid
      tty.foreground = job.pgid
      return 0
    case TIOCNOTTY:
      if (!controls(tty, process)) throw fail(E.NOTTY)
      if (job.sid === process.pid) leaderEnded(kernel, tty, process)
      return 0
    default:
      return undefined
  }
}

/** What `open` of a terminal does without O_NOCTTY: a session leader that has none, opening one that is nobody's, gets it. */
export function takeOpened (kernel: Kernel, process: Process, tty: Tty): void {
  const job = jobOf(process)
  if (job.sid !== process.pid || tty.session !== 0 || controllingOf(kernel, process) !== undefined) return
  tty.session = process.pid
  tty.foreground = job.pgid
}

const membersOfSession = (kernel: Kernel, sid: number): number =>
  [...kernel.processes.values()].filter((process) => process.status === undefined && jobOf(process).sid === sid).length

/** The session leader ended or gave the terminal up: the group in front hears SIGHUP, and nobody has the terminal. */
export function leaderEnded (kernel: Kernel, tty: Tty, leader: Process): void {
  if (tty.session !== leader.pid) return
  const { foreground } = tty
  tty.session = 0
  tty.foreground = 0
  signalGroup(kernel, foreground, SIGHUP, leader)
  signalGroup(kernel, foreground, SIGCONT, leader)
}
