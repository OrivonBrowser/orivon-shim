// `timerfd_create`, `timerfd_settime` and `timerfd_gettime` (85 to 87). `struct itimerspec` is two `struct timespec` of
// 16 bytes (seconds at 0, nanoseconds at 8): the interval, then the value.

import { fromMonotonic, wallMs } from '../clock.js'
import { E, refuse } from '../errno.js'
import { TimerFile } from '../events/timer-file.js'
import type { Call } from '../types.js'
import { int, pointer } from './linux-files.js'
import { IN_CLOEXEC, IN_NONBLOCK } from './linux-inotify.js'
import type { LinuxCalls } from './linux.js'

const CLOCK_REALTIME = 0
/** REALTIME, MONOTONIC and BOOTTIME. */
const CLOCKS: ReadonlySet<number> = new Set([0, 1, 7])
/** They wake a computer that sleeps, which Linux lets only the administrator ask for. */
const ALARM_CLOCKS: ReadonlySet<number> = new Set([8, 9])
const ABSTIME = 1
const CANCEL_ON_SET = 2
const SPEC = 16

function nanosecondsAt (call: Call, at: number): bigint {
  const seconds = BigInt.asIntN(64, call.memory.readU64(at))
  const nanoseconds = call.memory.readU32(at + 8) | 0
  if (seconds < 0n || nanoseconds < 0 || nanoseconds >= 1_000_000_000) refuse(E.INVAL)
  return seconds * 1_000_000_000n + BigInt(nanoseconds)
}

function writeTime (call: Call, at: number, milliseconds: number): void {
  const nanoseconds = BigInt(Math.max(0, Math.round(milliseconds * 1e6)))
  call.memory.u64(at, nanoseconds / 1_000_000_000n)
  call.memory.u64(at + 8, nanoseconds % 1_000_000_000n)
}

/** What is left of the timer, and its interval, as `timerfd_gettime` answers it. */
function writeSetting (call: Call, at: number, timer: TimerFile): void {
  const { left, interval } = timer.setting()
  writeTime(call, at, interval)
  // A timer that is due and not yet counted still reads as armed.
  writeTime(call, at + SPEC, left === undefined ? 0 : Math.max(left, 1e-6))
}

function timerAt (call: Call, fd: number): TimerFile {
  const { file } = call.fds.need(fd)
  if (!(file instanceof TimerFile)) refuse(E.INVAL)
  return file as TimerFile
}

export const linuxTimerfd: LinuxCalls = {
  85: (call, clockArg, flagsArg) => {
    const clock = int(clockArg)
    const flags = int(flagsArg)
    if ((flags & ~(IN_NONBLOCK | IN_CLOEXEC)) !== 0) return -E.INVAL
    if (ALARM_CLOCKS.has(clock)) return -E.PERM
    if (!CLOCKS.has(clock)) return -E.INVAL
    return call.fds.add(new TimerFile(clock, (flags & IN_NONBLOCK) !== 0), { closeOnExec: (flags & IN_CLOEXEC) !== 0 })
  },
  86: (call, fd, flagsArg, newPtr, oldPtr) => {
    const flags = int(flagsArg)
    if ((flags & ~(ABSTIME | CANCEL_ON_SET)) !== 0) return -E.INVAL
    const timer = timerAt(call, int(fd))
    const at = pointer(newPtr)
    if (at === 0) return -E.FAULT
    const interval = nanosecondsAt(call, at)
    const value = nanosecondsAt(call, at + SPEC)
    const old = pointer(oldPtr)
    if (old !== 0) {
      call.memory.bytes(old, 2 * SPEC)
      writeSetting(call, old, timer)
    }
    const every = Number(interval) / 1e6
    if (value === 0n) timer.set(undefined, every)
    else if ((flags & ABSTIME) === 0) timer.set(performance.now() + Number(value) / 1e6, every)
    else if (timer.clock === CLOCK_REALTIME) timer.set(Number(value) / 1e6, every, wallMs(call.process.clockOffsets))
    else timer.set(fromMonotonic(value, call.process.clockOffsets), every)
    return 0
  },
  87: (call, fd, ptr) => {
    const timer = timerAt(call, int(fd))
    const at = pointer(ptr)
    call.memory.bytes(at, 2 * SPEC)
    writeSetting(call, at, timer)
    return 0
  }
}
