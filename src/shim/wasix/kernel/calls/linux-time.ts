// Sleeping and timers. A `timespec` is seconds at 0 (64 bits) and nanoseconds at 8, 16 bytes; a `timeval` is seconds
// at 0 and microseconds at 8, both 64 bits; an `itimerspec` or `itimerval` is the interval and then the value.

import { unsigned } from '../../../wasi/memory.js'
import { PathError } from '../../../wasi/fds.js'
import { E } from '../errno.js'
import { clockReadsMs, offsetMs, WALL_CLOCKS, wallMs } from '../clock.js'
import { createTimer, deleteTimer, Notify, TIMERS_MOST, timersOf, type Countdown } from '../posix-timers.js'
import { SIGNAL_MOST } from '../signals.js'
import type { Call } from '../types.js'
import type { LinuxCalls } from './linux.js'

const TIMER_ABSTIME = 1
const Clock = { REALTIME: 0, MONOTONIC: 1, PROCESS_CPU: 2, THREAD_CPU: 3, MONOTONIC_RAW: 4, MONOTONIC_COARSE: 6, REALTIME_ALARM: 8, BOOTTIME_ALARM: 9, MOST: 11 } as const

const number = (value: bigint): number => Number(BigInt.asIntN(64, value))
const pointer = (value: bigint): number => unsigned(Number(BigInt.asIntN(32, value)))

/** What a clock reads now, in milliseconds, with what `clock_time_set` added to it. */
function clockMs (call: Call, clock: number): number {
  const set = offsetMs(call.process.clockOffsets, clock)
  const { cpu } = call.process
  const processor = clock === Clock.PROCESS_CPU || clock === Clock.THREAD_CPU
  return (processor ? cpu.total() : clockReadsMs(clock, call.process.clockOffsets)) + set
}

/** A `timespec` in milliseconds, or undefined where Linux answers EINVAL. */
function readTimespec (call: Call, at: number): number | undefined {
  const seconds = Number(BigInt.asIntN(64, call.memory.readU64(at)))
  const nanoseconds = call.memory.readU32(at + 8) | 0
  return seconds < 0 || nanoseconds < 0 || nanoseconds >= 1e9 ? undefined : seconds * 1000 + nanoseconds / 1e6
}

function writeTime (call: Call, at: number, milliseconds: number, perSecond: number): void {
  const units = Math.ceil(milliseconds * (perSecond / 1000))
  call.memory.u64(at, BigInt(Math.floor(units / perSecond)))
  call.memory.u64(at + 8, BigInt(units % perSecond))
}

async function sleep (call: Call, clock: number, flags: number, request: number, remain: number): Promise<number> {
  if (clock < 0 || clock > Clock.MOST || clock === Clock.THREAD_CPU || clock === 10) return -E.INVAL
  if (clock >= Clock.MONOTONIC_RAW && clock <= Clock.MONOTONIC_COARSE) return -E.NOTSUP
  if (clock === Clock.REALTIME_ALARM || clock === Clock.BOOTTIME_ALARM) return -E.PERM
  const time = readTimespec(call, request)
  if (time === undefined) return -E.INVAL
  const absolute = (flags & TIMER_ABSTIME) !== 0
  const length = absolute ? time - clockMs(call, clock) : time
  if (length <= 0) return 0
  const end = performance.now() + length
  const until = absolute && WALL_CLOCKS.has(clock) ? () => performance.now() + time - clockMs(call, clock) : end
  try {
    await call.wait([], () => undefined, { until })
  } catch (error) {
    if (!(error instanceof PathError) || error.errno !== E.INTR) throw error
    if (remain !== 0 && !absolute) writeTime(call, remain, Math.max(0, end - performance.now()), 1e9)
    return -E.INTR
  }
  return 0
}

/** `struct itimerspec` or `itimerval`: 32 bytes, each half 16. */
function writeCountdown (call: Call, at: number, countdown: Countdown, perSecond: number): void {
  if (at === 0) return
  call.memory.bytes(at, 32).fill(0)
  writeTime(call, at, countdown.interval, perSecond)
  writeTime(call, at + 16, countdown.left, perSecond)
}

function itimer (call: Call, which: number, next: number, old: number): number {
  if (which < 0 || which > 2) return -E.INVAL
  const countdown = timersOf(call.kernel, call.process).itimers[which] as Countdown
  let interval = 0
  let value = 0
  if (next !== 0) {
    const read = (at: number): number | undefined => {
      const seconds = Number(BigInt.asIntN(64, call.memory.readU64(at)))
      const micro = Number(BigInt.asIntN(64, call.memory.readU64(at + 8)))
      return seconds < 0 || micro < 0 || micro >= 1e6 ? undefined : seconds * 1000 + micro / 1000
    }
    const every = read(next)
    const first = read(next + 16)
    if (every === undefined || first === undefined) return -E.INVAL
    interval = every
    value = first
  }
  writeCountdown(call, old, countdown, 1e6)
  if (next !== 0) countdown.set(value === 0 ? undefined : value, interval)
  return 0
}

/** `struct sigevent`: the value at 0, the signal at 4, how to notify at 8, the thread at 12. */
function create (call: Call, clock: number, event: number, result: number): number {
  if (clock < 0 || clock > Clock.MOST || clock === 10) return -E.INVAL
  if (clock === Clock.REALTIME_ALARM || clock === Clock.BOOTTIME_ALARM) return -E.PERM
  const own = timersOf(call.kernel, call.process)
  if (own.posix.size >= TIMERS_MOST) return -E.AGAIN
  call.memory.bytes(result, 4)
  const given = event !== 0
  const notify = given ? call.memory.readU32(event + 8) : Notify.SIGNAL
  const signal = given ? call.memory.readU32(event + 4) : 14
  if (![Notify.SIGNAL, Notify.NONE, Notify.THREAD, Notify.THREAD_ID].includes(notify as 0)) return -E.INVAL
  if (notify !== Notify.NONE && (signal < 1 || signal > SIGNAL_MOST)) return -E.INVAL
  const thread = notify === Notify.THREAD_ID ? call.memory.readU32(event + 12) : 0
  if (notify === Notify.THREAD_ID && !call.process.threads.has(thread)) return -E.INVAL
  const timer = createTimer(call.kernel, call.process, {
    clock, notify, signal, thread, value: given ? call.memory.readU32(event) : own.next
  })
  call.memory.u32(result, timer.id)
  return 0
}

export const linuxTime: LinuxCalls = {
  115: (call, clock, flags, request, remain) => sleep(call, number(clock), number(flags), pointer(request), pointer(remain)),
  102: (call, which, value) => {
    const n = number(which)
    if (n < 0 || n > 2) return -E.INVAL
    writeCountdown(call, pointer(value), timersOf(call.kernel, call.process).itimers[n] as Countdown, 1e6)
    return 0
  },
  103: (call, which, next, old) => itimer(call, number(which), pointer(next), pointer(old)),
  107: (call, clock, event, result) => create(call, number(clock), pointer(event), pointer(result)),
  108: (call, id, value) => {
    const timer = timersOf(call.kernel, call.process).posix.get(number(id))
    if (timer === undefined) return -E.INVAL
    if (pointer(value) === 0) return -E.FAULT
    writeCountdown(call, pointer(value), timer.countdown, 1e9)
    return 0
  },
  109: (call, id) => timersOf(call.kernel, call.process).posix.get(number(id))?.overrun ?? -E.INVAL,
  110: (call, id, flags, next, old) => {
    const timer = timersOf(call.kernel, call.process).posix.get(number(id))
    if (timer === undefined) return -E.INVAL
    const at = pointer(next)
    const interval = readTimespec(call, at)
    const value = readTimespec(call, at + 16)
    if (interval === undefined || value === undefined) return -E.INVAL
    writeCountdown(call, pointer(old), timer.countdown, 1e9)
    let delay: number | undefined
    const absolute = (number(flags) & TIMER_ABSTIME) !== 0
    if (value !== 0) delay = absolute ? Math.max(0, value - clockMs(call, timer.clock)) : value
    timer.overrun = 0
    timer.countdown.set(delay, interval, absolute && WALL_CLOCKS.has(timer.clock) ? wallMs(call.process.clockOffsets) : undefined)
    return 0
  },
  111: (call, id) => deleteTimer(call.kernel, call.process, number(id)) ? 0 : -E.INVAL
}
