// The host call beside WASIX's, `orivon_32v1.syscall(number, a, b, c, d, e, f) -> i64`: what a program asks of Linux that
// WASIX has no function for. The numbers are Linux's asm-generic ones, the structures are as the C library's headers lay
// them out, and the answer is 0 or more, or minus an errno as `errno.h` numbers it. Each part that answers some numbers
// keeps a table of its own and lists it in TABLES.

import { toErrno } from '../../../wasi/host.js'
import { Gone } from '../call.js'
import { E } from '../errno.js'
import { linuxComputer } from './linux-computer.js'
import { linuxFcntl } from './linux-fcntl.js'
import { linuxLibraries } from './libraries.js'
import { linuxIdentity } from './linux-identity.js'
import { linuxInotify } from './linux-inotify.js'
import { linuxIpc } from './linux-ipc.js'
import { linuxMqueue } from './linux-mqueue.js'
import { linuxNamedSemaphores } from './linux-named-semaphores.js'
import { linuxIoctl } from './linux-ioctl.js'
import { linuxJobCalls } from './linux-jobs.js'
import { linuxProcessCalls } from './linux-process.js'
import { linuxSchedCalls } from './linux-sched.js'
import { linuxOtherCalls } from './linux-others.js'
import { linuxLocks } from './linux-locks.js'
import { linuxMessages } from './linux-messages.js'
import { linuxMeta } from './linux-meta.js'
import { linuxMoving } from './linux-moving.js'
import { linuxNames } from './linux-names.js'
import { linuxOwn } from './linux-own.js'
import { linuxPaths } from './linux-paths.js'
import { linuxPoll } from './linux-poll.js'
import { linuxSignalfd } from './linux-signalfd.js'
import { linuxShared } from './linux-shared.js'
import { linuxSignals } from './linux-signals.js'
import { linuxSockets } from './linux-sockets.js'
import { linuxSpace } from './linux-space.js'
import { linuxTime } from './linux-time.js'
import { linuxTimerfd } from './linux-timerfd.js'
import { linuxXattr } from './linux-xattr.js'
import type { Call, CallFamily, Program } from '../types.js'

/**
 * Answers one number. Every argument is 64 bits: a pointer or an unsigned value widened with zeros, an `int` with its sign.
 * Answers 0 or more, or minus an errno; a thrown failure (`fail`, an orivon.* rejection) is answered the same way.
 */
export type LinuxHandler = (call: Call, a: bigint, b: bigint, c: bigint, d: bigint, e: bigint, f: bigint) => number | Promise<number>
export type LinuxCalls = Readonly<Record<number, LinuxHandler>>

/** fanotify watches the whole computer's files, which an ordinary user may not: EPERM, as Linux answers one. */
const linuxFanotify: LinuxCalls = { 262: () => -E.PERM, 263: () => -E.PERM }

/** No io_uring, as on a Linux that has it switched off: event libraries ask at every start and use epoll, so no line is printed. */
const linuxIoUring: LinuxCalls = { 425: () => -E.NOSYS, 426: () => -E.NOSYS, 427: () => -E.NOSYS }

const TABLES: readonly LinuxCalls[] = [linuxLocks, linuxIoctl, linuxIdentity, linuxSockets, linuxMessages, linuxNames, linuxPaths, linuxMoving, linuxSpace, linuxFcntl, linuxInotify, linuxPoll, linuxSignalfd, linuxTimerfd, linuxFanotify, linuxIoUring, linuxJobCalls, linuxProcessCalls, linuxSchedCalls, linuxOtherCalls, linuxSignals, linuxTime, linuxIpc, linuxMqueue, linuxNamedSemaphores, linuxComputer, linuxShared, linuxXattr, linuxMeta, linuxLibraries, linuxOwn]

export function linuxTable (tables: readonly LinuxCalls[] = TABLES): ReadonlyMap<number, LinuxHandler> {
  const table = new Map<number, LinuxHandler>()
  for (const [number, handler] of tables.flatMap((part) => Object.entries(part))) {
    if (table.has(Number(number))) throw new Error(`two parts of the kernel answer the Linux call ${number}`)
    table.set(Number(number), handler)
  }
  return table
}

function refusal (error: unknown): number {
  // A thread that is gone hears nothing: the kernel answers its end.
  if (error instanceof Gone) throw error
  // A pointer or length that leaves the program's memory, which Linux calls a fault.
  if (error instanceof RangeError) return -E.FAULT
  try {
    return -toErrno(error)
  } catch {
    console.error('orivon WASIX host: a call failed with no errno', error)
    return -E.IO
  }
}

/** The numbers each program has been told are not answered. */
const told = new WeakMap<Program, Set<number>>()

function unanswered (call: Call, number: number): number {
  const { program } = call.process
  const numbers = told.get(program) ?? new Set<number>()
  told.set(program, numbers)
  if (!numbers.has(number)) {
    numbers.add(number)
    console.warn(`orivon WASIX host: ${program.path} made the Linux call ${number}, which nothing here answers, so it fails with ENOSYS`)
  }
  return -E.NOSYS
}

export function linuxFamily (tables?: readonly LinuxCalls[]): CallFamily {
  const table = linuxTable(tables)
  return {
    syscall: (call, number: number, a: bigint, b: bigint, c: bigint, d: bigint, e: bigint, f: bigint) => {
      const handler = table.get(number)
      if (handler === undefined) return unanswered(call, number)
      try {
        // What is known at once is answered in this turn: the thread that asked has not gone to sleep by then.
        const result = handler(call, a, b, c, d, e, f)
        return result instanceof Promise ? result.catch(refusal) : result
      } catch (error) {
        return refusal(error)
      }
    }
  }
}

export const linuxCalls: CallFamily = linuxFamily()
