// What the files of one process are written from.

import { bytesHeld } from '../../../../memory-size.js'
import { cpuMsOf } from '../../../jobs/usage.js'
import { parentPidOf } from '../../../jobs/groups.js'
import { controllingOf } from '../../../pty/control.js'
import { processSignals } from '../../../signal-state.js'
import type { KernelProcess, KernelThread } from '../../../process.js'
import type { Kernel, Process } from '../../../types.js'
import { bootTime } from '../machine.js'

/** The size of a page as the C library says it (`getpagesize`): a WebAssembly page. */
export const PAGE = 65536
/** The ticks a second `stat` counts in. */
export const HERTZ = 100

export interface Facts {
  readonly pid: number
  readonly tid: number
  readonly comm: string
  readonly state: 'R' | 'S' | 'T' | 'Z'
  readonly ppid: number
  readonly pgrp: number
  readonly session: number
  readonly ttyNumber: number
  readonly foreground: number
  /** Ticks. */
  readonly userTime: number
  readonly childTime: number
  readonly nice: number
  readonly threads: number
  /** Ticks between the start of the computer and of the program. */
  readonly startTime: number
  /** Where its arguments and its environment lie in its memory, zeros before it has asked for them. */
  readonly text: readonly [argStart: number, argEnd: number, envStart: number, envEnd: number]
  /** Bytes of the program's memory. */
  readonly size: number
}

export function sizeOf (process: Process): number {
  return process.status === undefined ? bytesHeld(process) : 0
}

/**
 * A thread says which futex it will wait on a moment before the engine has it asleep, and a wake that comes in between finds nobody.
 * A program that reads S here counts on its next wake to find the sleeper, as on Linux: so it is S once it has slept this long, in ms.
 */
const ASLEEP_MS = 1

function sleeps (process: KernelProcess, thread: KernelThread): boolean {
  return thread.waits.size > 0 || (thread.channel.futex !== undefined && process.cpu.blockedFor(thread.cpuSlot) >= ASLEEP_MS)
}

function stateOf (process: KernelProcess, threads: readonly KernelThread[]): Facts['state'] {
  if (process.status !== undefined) return 'Z'
  if (process.job.stopped !== 0) return 'T'
  // A signal the process has yet to take has woken it, as `kill` leaves a sleeper runnable before it returns: one
  // marked for a thread, or kept for a child that is not ready for it.
  const sent = (processSignals(process).early?.held.length ?? 0) > 0
  return !sent && threads.every((thread) => sleeps(process, thread) && thread.channel.untakenSignals().length === 0) ? 'S' : 'R'
}

export function factsOf (kernel: Kernel, process: Process, thread?: KernelThread): Facts {
  const own = process as KernelProcess
  const threads = [...own.threads.values()] as KernelThread[]
  const tty = controllingOf(kernel, own)
  const { attributes } = own
  // A process's line is its first thread's (all of them once that one has left); a caller reading itself is computing,
  // so it says R as under Linux.
  const first = threads.filter((each) => each.tid === own.pid)
  const shown = thread !== undefined ? [thread] : first.length > 0 ? first : threads
  return {
    pid: own.pid,
    tid: thread?.tid ?? own.pid,
    comm: thread?.name ?? attributes.name,
    state: stateOf(own, shown),
    ppid: parentPidOf(kernel, own),
    pgrp: own.group,
    session: own.session,
    ttyNumber: tty === undefined ? 0 : (136 << 8) | tty.number,
    foreground: tty?.foreground ?? -1,
    userTime: Math.floor(cpuMsOf(own) / (1000 / HERTZ)),
    childTime: Math.floor(attributes.childCpuMs / (1000 / HERTZ)),
    nice: attributes.nice,
    threads: threads.length,
    startTime: Math.max(0, Math.floor((own.startedAt - bootTime(kernel)) / (1000 / HERTZ))),
    text: own.status === undefined ? [own.startText.args?.start ?? 0, own.startText.args?.end ?? 0, own.startText.env?.start ?? 0, own.startText.env?.end ?? 0] : [0, 0, 0, 0],
    size: sizeOf(own)
  }
}

/** `/proc/<pid>/stat`: the 52 numbers of Linux's line. */
export function statLine (facts: Facts): string {
  const pages = facts.size / PAGE
  const fields: Array<number | string> = [
    facts.tid, `(${facts.comm})`, facts.state, facts.ppid, facts.pgrp, facts.session, facts.ttyNumber, facts.foreground,
    4194560, 0, 0, 0, 0, facts.userTime, 0, facts.childTime, 0, 20 + facts.nice, facts.nice, facts.threads, 0, facts.startTime,
    facts.size, pages, '4294967295', 65536, 131072, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 17, 0, 0, 0, 0, 0, 0,
    0, 0, 0, ...facts.text, 0
  ]
  return `${fields.slice(0, 52).join(' ')}\n`
}

export function statmLine (facts: Facts): string {
  const pages = facts.size / PAGE
  return `${pages} ${pages} 0 1 0 ${pages} 0\n`
}
