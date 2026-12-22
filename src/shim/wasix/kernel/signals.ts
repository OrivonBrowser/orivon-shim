// What a signal does when it arrives: set it for a thread that handles it, or take its default action. The C library keeps
// its own handlers, masks and default actions (a program that uses it has told the kernel so, with `callback_signal`), so
// the kernel only marks the signal pending in the thread's channel, ends the call the thread waits in with INTR, and wakes
// it from a futex again and again until it has taken it. A program that never told the kernel gets the default action here.
// A thread that only computes hears a signal at its next call; one that makes none for a few seconds while a signal
// whose default action ends a program waits for it is ended by that signal, so that `kill` always ends.

import { Flag } from '../channel.js'
import { REWAKE_MS, SIGNAL_GRACE_MS } from './limits.js'
import type { Kernel, Process, Thread } from './types.js'

export const SIGINT = 2
export const SIGQUIT = 3
export const SIGABRT = 6
export const SIGKILL = 9
export const SIGPIPE = 13
export const SIGALRM = 14
export const SIGCHLD = 17
export const SIGWINCH = 28

/** The highest signal number there is room for. */
export const SIGNAL_MOST = 63
/** Signals whose default action is to be ignored, or to stop, which this host has no way to do: CHLD, CONT, STOP, TSTP, TTIN, TTOU, URG, WINCH. */
const IGNORED_BY_DEFAULT: ReadonlySet<number> = new Set([SIGCHLD, 18, 19, 20, 21, 22, 23, SIGWINCH])
/** The longest pause between two wakes of a thread that has not taken its signal and is not waiting on a futex. */
const SLOWEST_REWAKE_MS = 200

const waking = new WeakSet<Thread>()

/** Wakes a thread out of a futex wait: once now, then until it has taken its signals, since it may only now be going in. */
function rewake (thread: Thread): void {
  const wake = (): boolean => {
    const address = thread.channel.futex
    const { buffer } = thread.process.rawMemory
    if (address === undefined || address % 4 !== 0 || address >= buffer.byteLength) return false
    Atomics.notify(new Int32Array(buffer), address / 4)
    return true
  }
  wake()
  if (waking.has(thread)) return
  waking.add(thread)
  let pause = REWAKE_MS
  const again = (): void => {
    if (thread.ended || !thread.channel.hasFlag(Flag.SIGNAL)) { waking.delete(thread); return }
    pause = wake() ? REWAKE_MS : Math.min(pause * 2, SLOWEST_REWAKE_MS)
    setTimeout(again, pause)
  }
  setTimeout(again, pause)
}

const overdue = new WeakMap<Thread, Map<number, () => void>>()

/**
 * Ends the program by `signal` when no thread has taken it after the grace time: a thread that only computes hears
 * nothing, and whoever sent the signal expects the program gone.
 */
function endUnlessTaken (kernel: Kernel, thread: Thread, signal: number): void {
  const { process } = thread
  let waiting = overdue.get(thread)
  if (waiting === undefined) overdue.set(thread, waiting = new Map())
  waiting.get(signal)?.()
  const cancel = (): void => { clearTimeout(timer); process.cleanups.delete(cancel) }
  const timer = setTimeout(() => {
    cancel()
    if (!thread.ended && thread.channel.isPending(signal)) kernel.endProcess(process, { signal })
  }, SIGNAL_GRACE_MS)
  waiting.set(signal, cancel)
  process.cleanups.add(cancel)
}

/** Puts `signal` on a thread: it takes it when its call returns, and a call that waits fails with INTR. */
export function postSignal (thread: Thread, signal: number): void {
  if (thread.ended) return
  thread.channel.addSignal(signal)
  thread.interrupt()
  rewake(thread)
}

/** The thread that takes a signal sent to the whole process soonest. */
function takerOf (process: Process): Thread | undefined {
  const threads = [...process.threads.values()]
  const first = threads[0]
  // One inside a call takes it as the call returns; only one that computes is passed over.
  if (first === undefined || first.waiting || first.channel.read() !== undefined) return first
  return threads.find((thread) => thread.waiting) ?? first
}

/**
 * Sends a signal to a process, or to one thread of it. A signal to the process goes to its first thread, the one whose
 * C library registered the handlers, or, while that one computes, to a thread that waits; a thread that blocks it keeps
 * it pending until it unblocks it.
 */
export function deliver (kernel: Kernel, process: Process, signal: number, thread?: Thread, endsUnheard = true): void {
  if (signal <= 0 || signal > SIGNAL_MOST || process.status !== undefined) return
  if (signal === SIGKILL) { kernel.endProcess(process, { signal }); return }
  if (!process.signals.handled) {
    if (process.signals.ignored.has(signal) || IGNORED_BY_DEFAULT.has(signal)) return
    kernel.endProcess(process, { signal })
    return
  }
  const target = thread ?? takerOf(process)
  if (target === undefined) return
  // One already pending has its time running.
  const fresh = !target.channel.isPending(signal)
  postSignal(target, signal)
  if (fresh && endsUnheard && !IGNORED_BY_DEFAULT.has(signal)) endUnlessTaken(kernel, target, signal)
}

/**
 * `kill` as a program calls it, and Ctrl-C in its terminal. As Wasmer does, a process that waits for a child passes the
 * signal to its children and does not take it, so a shell lives while what it started is interrupted. SIGKILL is never
 * passed on.
 */
export function signalFromProgram (kernel: Kernel, process: Process, signal: number): void {
  if (signal !== SIGKILL && (process.joining ?? 0) > 0) {
    const alive = [...process.children].filter((child) => child.status === undefined)
    if (alive.length > 0) {
      for (const child of alive) signalFromProgram(kernel, child, signal)
      return
    }
  }
  deliver(kernel, process, signal)
}

// ---- Timers ---------------------------------------------------------------------------------------------------------

const LONGEST_TIMER_MS = 0x7fffffff
const timers = new WeakMap<Process, Map<number, ReturnType<typeof setTimeout>>>()

function timersOf (process: Process): Map<number, ReturnType<typeof setTimeout>> {
  let own = timers.get(process)
  if (own === undefined) {
    const made = new Map<number, ReturnType<typeof setTimeout>>()
    own = made
    timers.set(process, made)
    process.cleanups.add(() => {
      for (const timer of made.values()) clearTimeout(timer)
      made.clear()
      timers.delete(process)
    })
  }
  return own
}

/**
 * `proc_raise_interval`: `signal` after `intervalNs`, and again every `intervalNs` when `repeat`. Replaces the timer the
 * process had for that signal; 0 cancels it. The unit is nanoseconds, as the call's `timestamp` type says.
 */
export function setSignalTimer (kernel: Kernel, process: Process, signal: number, intervalNs: bigint, repeat: boolean): void {
  const own = timersOf(process)
  const before = own.get(signal)
  if (before !== undefined) clearTimeout(before)
  own.delete(signal)
  if (intervalNs <= 0n) return
  const interval = Math.max(1, Number(intervalNs) / 1e6)
  let due = performance.now() + interval
  const arm = (): void => {
    const left = due - performance.now()
    own.set(signal, setTimeout(() => {
      if (performance.now() < due) { arm(); return }
      own.delete(signal)
      if (repeat) {
        // Missed turns are not made up, as a real interval timer's signals do not queue.
        do due += interval; while (due <= performance.now())
        arm()
      }
      // The program asked for this one itself: nobody waits for it to be gone.
      deliver(kernel, process, signal, undefined, false)
    }, Math.min(Math.max(0, Math.ceil(left)), LONGEST_TIMER_MS)))
  }
  arm()
}
