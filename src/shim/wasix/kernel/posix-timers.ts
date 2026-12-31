// `setitimer`, `alarm` and the POSIX timers, held by the kernel so that they run while a program computes, and live
// through `exec` as far as Linux keeps them. A timer's signal reaches a thread that only computes at its next call.

import { WALL_LOOK_MS } from './clock.js'
import { deliver, SIGALRM } from './signals.js'
import { processSignals, SI_TIMER, threadSignals } from './signal-state.js'
import type { KernelProcess } from './process.js'
import type { Kernel, Process, Thread } from './types.js'

const LONGEST_TIMER_MS = 0x7fffffff
/** The shortest wait before a processor clock is read again: it may stand still while the program is blocked. */
const CPU_LOOK_MS = 10
/** `CLOCK_PROCESS_CPUTIME_ID` and `CLOCK_THREAD_CPUTIME_ID`: a timer on either counts the program's processor time. */
const PROCESSOR_CLOCKS = [2, 3]
/** The signals of ITIMER_REAL, ITIMER_VIRTUAL and ITIMER_PROF. */
const ITIMER_SIGNALS = [SIGALRM, 26, 27] as const
/** The most POSIX timers one process holds at once. */
export const TIMERS_MOST = 1024

export const Notify = { SIGNAL: 0, NONE: 1, THREAD: 2, THREAD_ID: 4 } as const

/** Milliseconds, on the steady clock a program's monotonic one is read from: what a delay is counted on. */
export const nowMs = (): number => performance.timeOrigin + performance.now()

/** One delay that may repeat: armed while `due` is set. With `used` it counts processor time, not time gone by; set to a time of day, it goes by the wall clock. */
export class Countdown {
  due: number | undefined
  interval = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  /** The wall clock, where it was set to a time of it. */
  #wall: (() => number) | undefined

  constructor (readonly expired: (times: number) => void, readonly used?: () => number) {}

  #now (): number { return (this.#wall ?? this.used ?? nowMs)() }

  set (delayMs: number | undefined, intervalMs: number, wall?: () => number): void {
    clearTimeout(this.#timer)
    this.#wall = wall
    this.interval = delayMs === undefined ? 0 : intervalMs
    this.due = delayMs === undefined ? undefined : this.#now() + delayMs
    if (this.due !== undefined) this.#arm()
  }

  /** Milliseconds to the next expiry, 0 when not armed. */
  get left (): number {
    return this.due === undefined ? 0 : Math.max(0.001, this.due - this.#now())
  }

  #arm (): void {
    const left = (this.due as number) - this.#now()
    this.#timer = setTimeout(() => {
      const late = this.#now() - (this.due as number)
      if (late < 0) { this.#arm(); return }
      let times = 1
      if (this.interval > 0) {
        times += Math.floor(late / this.interval)
        this.due = (this.due as number) + times * this.interval
        this.#arm()
      } else {
        this.due = undefined
      }
      this.expired(times)
    }, Math.min(Math.max(this.used === undefined ? 0 : CPU_LOOK_MS, Math.ceil(left)), this.#wall === undefined ? LONGEST_TIMER_MS : WALL_LOOK_MS))
  }
}

export interface PosixTimer {
  readonly id: number
  readonly clock: number
  readonly notify: number
  readonly signal: number
  readonly value: number
  readonly thread: number
  readonly countdown: Countdown
  overrun: number
}

export interface Timers {
  readonly itimers: Countdown[]
  readonly posix: Map<number, PosixTimer>
  next: number
}

const held = new WeakMap<Process, Timers>()

const processorTime = (process: Process) => (): number => (process as KernelProcess).cpu.total()

export function timersOf (kernel: Kernel, process: Process): Timers {
  let own = held.get(process)
  if (own === undefined) {
    own = {
      // ITIMER_REAL counts time gone by; ITIMER_VIRTUAL and ITIMER_PROF the program's processor time.
      itimers: ITIMER_SIGNALS.map((signal, which) => new Countdown(() => {
        // The program asked for this one itself: nobody waits for it to be gone.
        deliver(kernel, process, signal, undefined, false)
      }, which === 0 ? undefined : processorTime(process))),
      posix: new Map(),
      next: 0
    }
    held.set(process, own)
  }
  return own
}

/** The signal of `timer` is queued or marked and not yet taken. */
function untaken (process: Process, timer: PosixTimer): boolean {
  const queues = [processSignals(process).queue, ...[...process.threads.values()].map((thread) => threadSignals(thread).queue)]
  if (queues.some((queue) => queue.some((info) => info.timer === timer.id))) return true
  return [...process.threads.values()].some((thread) => thread.channel.isPending(timer.signal) &&
    threadSignals(thread).delivering.some((info) => info.timer === timer.id))
}

export function createTimer (kernel: Kernel, process: Process, made: Omit<PosixTimer, 'id' | 'countdown' | 'overrun'>): PosixTimer {
  const own = timersOf(kernel, process)
  const id = own.next++
  const timer: PosixTimer = {
    ...made,
    id,
    overrun: 0,
    countdown: new Countdown((times) => {
      if (timer.notify === Notify.NONE) return
      if (untaken(process, timer)) { timer.overrun += times; return }
      timer.overrun = times - 1
      let thread: Thread | undefined
      if ((timer.notify & Notify.THREAD_ID) !== 0) {
        thread = process.threads.get(timer.thread)
        if (thread === undefined) return
      }
      deliver(kernel, process, timer.signal, thread, false,
        { signal: timer.signal, code: SI_TIMER, value: timer.value, timer: id, overrun: timer.overrun })
    }, PROCESSOR_CLOCKS.includes(made.clock) ? processorTime(process) : undefined)
  }
  own.posix.set(id, timer)
  return timer
}

export function deleteTimer (kernel: Kernel, process: Process, id: number): boolean {
  const own = timersOf(kernel, process)
  own.posix.get(id)?.countdown.set(undefined, 0)
  return own.posix.delete(id)
}

/** `exec` drops the POSIX timers and keeps the interval timers; the end of the process stops both. */
export function stopTimers (process: Process, all: boolean): void {
  const own = held.get(process)
  if (own === undefined) return
  for (const timer of own.posix.values()) timer.countdown.set(undefined, 0)
  own.posix.clear()
  if (!all) return
  for (const itimer of own.itimers) itimer.set(undefined, 0)
  held.delete(process)
}
