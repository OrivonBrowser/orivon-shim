// What a signal does when it arrives: set it for a thread that handles it, or take its default action. The C library keeps
// its own handlers, masks and default actions (a program that uses it has told the kernel so, with `callback_signal`), so
// the kernel only marks the signal pending in the thread's channel, ends the call the thread waits in with INTR, and wakes
// it from a futex again and again until it has taken it. A program that never told the kernel gets the default action here.
// A thread that only computes hears a signal at its next loop, where its module was rewritten to look (preempt-checks.ts),
// else at its next call; one that takes none for a few seconds while a signal whose default action ends a program waits
// for it is ended by that signal, so that `kill` always ends.

import { wakeFutex } from './shared/futex.js'
import { Flag } from '../channel.js'
import { heldUntilReady } from './early-signals.js'
import { stirSignalFiles } from './events/signal-file.js'
import { RLIMIT } from './jobs/attributes.js'
import { jobOf } from './jobs/groups.js'
import { isLent, lendsOn } from './lend.js'
import type { KernelProcess } from './process.js'
import { QUIET_SIGNALS, SIGSTOP, STOP_SIGNALS } from './jobs/state.js'
import { isBlocked, isHandled, isIgnored, resume, SIGCONT, stop, hasStopped } from './jobs/stop.js'
import { REWAKE_MS, SIGNAL_GRACE_MS } from './limits.js'
import { callerSignals, dequeue, enqueue, inSet, noteDelivering, pastPendingLimit, processSignals, SI_USER, threadSignals, UNBLOCKABLE, type SignalInfo } from './signal-state.js'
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
export const SIGNAL_MOST = 64
/** Signals that do not end a program that never told the kernel it handles any: CHLD, CONT, STOP, TSTP, TTIN, TTOU, URG, WINCH. */
const IGNORED_BY_DEFAULT: ReadonlySet<number> = new Set([SIGCHLD, 18, 19, 20, 21, 22, 23, SIGWINCH])
/** The longest pause between two wakes of a thread that has not taken its signal and is not waiting on a futex. */
const SLOWEST_REWAKE_MS = 200

const waking = new WeakSet<Thread>()

/** Wakes a thread out of a futex wait: once now, then until it has taken its signals, since it may only now be going in. */
function rewake (thread: Thread): void {
  const wake = (): boolean => {
    const address = thread.channel.futex
    return wakeFutex(thread.process.rawMemory, thread.process.memory.upper, address)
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

/** Sets the word a computing thread looks at, so that it takes its signal at its next loop (preempt-checks.ts). */
export function nudge (thread: Thread): void {
  const address = thread.channel.preemptWord
  // The program names the address: a word at no multiple of four is none, and must not stop a signal or a kill.
  if (address === undefined || address % 4 !== 0) return
  const { rawMemory } = thread.process
  if (rawMemory.buffer.byteLength < address + 4) rawMemory.grow(0)
  if (rawMemory.buffer.byteLength >= address + 4) Atomics.store(new Int32Array(rawMemory.buffer, address, 1), 0, 1)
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
    // A stopped program takes nothing until SIGCONT, which sends it again.
    if (thread.ended || !thread.channel.isPending(signal) || jobOf(process).stopped !== 0) return
    // One inside a call, a program being loaded for example, computes nothing and takes the signal when the call returns.
    if (thread.channel.read() !== undefined) endUnlessTaken(kernel, thread, signal)
    else kernel.endProcess(process, { signal })
  }, SIGNAL_GRACE_MS)
  waiting.set(signal, cancel)
  process.cleanups.add(cancel)
}

/** Puts `signal` on a thread: it takes it when its call returns, and a call that waits fails with INTR. */
export function postSignal (thread: Thread, signal: number): void {
  if (thread.ended) return
  // One that is marked anew was taken since it was last marked: the grace time of that marking is over.
  if (!thread.channel.isPending(signal)) overdue.get(thread)?.get(signal)?.()
  thread.channel.addSignal(signal)
  nudge(thread)
  thread.interrupt()
  rewake(thread)
}

/** The signals the C library keeps for itself (cancelling a thread): nobody ends a program for one untaken. */
const internal = (signal: number): boolean => signal >= 32 && signal <= 34

/** Whether a program that does not take `signal` in time is ended by it. */
export const endsUntaken = (signal: number): boolean => !internal(signal) && !IGNORED_BY_DEFAULT.has(signal)

/** Puts a signal that was pending on a thread onto the one that goes on in its place, which has its time anew. */
export function handOn (kernel: Kernel, thread: Thread, signal: number): void {
  postSignal(thread, signal)
  const own = threadSignals(thread).delivering.some((info) => info.signal === signal && info.ownTimer === true)
  if (!own && endsUntaken(signal)) endUnlessTaken(kernel, thread, signal)
}

const blocks = (thread: Thread, signal: number): boolean => inSet(threadSignals(thread).blocked, signal)

/** The thread that takes a signal sent to the whole process soonest, of those that do not block it. */
function takerOf (process: Process, signal: number): Thread | undefined {
  const threads = [...process.threads.values()].filter((thread) => !blocks(thread, signal))
  const first = threads[0]
  // One inside a call takes it as the call returns; only one that computes is passed over.
  if (first === undefined || first.waiting || first.channel.read() !== undefined) return first
  return threads.find((thread) => thread.waiting) ?? first
}

/**
 * A signal whose default action ends the program, sent to one whose C library has said that it neither handles, blocks
 * nor ignores it: Linux ends such a program at once, unless it has stopped, and it says nothing on its way out.
 */
function endsAtOnce (process: Process, signal: number, thread: Thread | undefined): boolean {
  // The library reports only the signals below 32: what a program does with a realtime one is its own to say.
  if (signal >= 32 || IGNORED_BY_DEFAULT.has(signal) || !jobOf(process).signals.told) return false
  if (isHandled(process, signal) || isIgnored(process, signal)) return false
  if (isBlocked(process, signal) && processSignals(process).saysMasks !== true) return false
  const meant = thread === undefined ? [...process.threads.values()] : [thread]
  if (meant.some((one) => inSet(threadSignals(one).awaited, signal))) return false
  // As Linux: a signal sent to the process ends it unless every thread blocks it, one sent to a thread unless that one does.
  if (meant.length === 0) return !isBlocked(process, signal)
  return meant.some((one) => !inSet((one.borrowed === process ? callerSignals(one) : threadSignals(one)).blocked, signal))
}

/** A child of a program that handles signals catches them before it has said so itself. */
export const catches = (process: Process): boolean => process.signals.handled || processSignals(process).early !== undefined

/** Whether the signal's own action leaves nothing to tell the program, which the kernel has then done itself. */
function actedAlone (kernel: Kernel, process: Process, signal: number): boolean {
  const { told } = jobOf(process).signals
  const unclaimed = told && !isHandled(process, signal) && !isBlocked(process, signal)
  if (STOP_SIGNALS.has(signal)) {
    if (signal !== SIGSTOP && (isIgnored(process, signal) || (catches(process) && !unclaimed))) return false
    if (signal === SIGSTOP || !process.signals.ignored.has(signal)) stop(kernel, process, signal)
    return true
  }
  // A signal that is ignored, by the program or by default, ends no wait.
  return told && QUIET_SIGNALS.has(signal) && (unclaimed || isIgnored(process, signal))
}

/**
 * A signal every thread it is for blocks, or that `sigtimedwait` waits for, is queued until a thread takes it, or a
 * signalfd reads it. Answers undefined for one that is not held so, and false when the queue is full.
 */
function queued (kernel: Kernel, process: Process, thread: Thread | undefined, info: SignalInfo): boolean | undefined {
  const all = [...process.threads.values()]
  const { signal } = info
  const awaited = (thread === undefined ? all : [thread]).some((one) => inSet(threadSignals(one).awaited, signal))
  const exec = processSignals(process).execBlocked
  const held = thread === undefined
    ? all.length > 0 ? all.every((one) => blocks(one, signal)) : exec !== undefined && inSet(exec, signal)
    : blocks(thread, signal)
  if (!awaited && !held) return undefined
  const queues = [processSignals(process).queue, ...all.map((one) => threadSignals(one).queue)]
  if (!awaited && pastPendingLimit(info, queues, (process as KernelProcess).attributes.limits[RLIMIT.SIGPENDING]!.soft)) return false
  const taken = enqueue(thread === undefined ? processSignals(process).queue : threadSignals(thread).queue, info)
  process.changed()
  stirSignalFiles(kernel, signal)
  return taken
}

/** The signal as the program takes it: handed to a thread, or its default action where the program takes none. */
function post (kernel: Kernel, process: Process, thread: Thread | undefined, endsUnheard: boolean, info: SignalInfo): boolean {
  const { signal } = info
  if (heldUntilReady(kernel, process, { ...info, thread, endsUnheard })) return true
  if (!process.signals.handled) {
    if (process.signals.ignored.has(signal) || IGNORED_BY_DEFAULT.has(signal)) return true
    kernel.endProcess(process, { signal })
    return true
  }
  const target = thread ?? takerOf(process, signal)
  if (target === undefined) return true
  // One already pending has its time running.
  const fresh = !target.channel.isPending(signal)
  if (!noteDelivering(threadSignals(target), info, !fresh)) return false
  if (thread === undefined) threadSignals(target).forAll.add(signal)
  else threadSignals(target).forAll.delete(signal)
  postSignal(target, signal)
  if (fresh && endsUnheard && endsUntaken(signal)) endUnlessTaken(kernel, target, signal)
  return true
}

/**
 * Sends a signal to a process, or to one thread of it. A signal to the process goes to its first thread, the one whose
 * C library registered the handlers, or, while that one computes, to a thread that waits. A stopped process takes only
 * SIGKILL and SIGCONT; the rest waits for it to go on. False when the queue for it is full.
 */
export function deliver (kernel: Kernel, process: Process, signal: number, thread?: Thread, endsUnheard = true, info?: SignalInfo): boolean {
  if (signal <= 0 || signal > SIGNAL_MOST || process.status !== undefined) return true
  if (signal === SIGKILL) { kernel.endProcess(process, { signal }); return true }
  const job = jobOf(process)
  if (!hasStopped(job) && endsAtOnce(process, signal, thread)) { kernel.endProcess(process, { signal }); return true }
  // A signal for a thread that lent nothing runs its handler at once, where the child's actions are a table of its own.
  const free = job.signals.ownVforkActions === true && thread !== undefined && !isLent(thread)
  if (job.signals.saysAfterVfork && !free && lends(process) && (isHandled(process, signal) || isIgnored(process, signal))) {
    held.set(process, [...held.get(process) ?? [], () => { deliver(kernel, process, signal, thread, endsUnheard, info) }])
    return true
  }
  if (job.stopped !== 0 && signal !== SIGCONT) {
    if (STOP_SIGNALS.has(signal)) return true
    return enqueue(job.waiting, { ...(info ?? { signal, code: SI_USER }), thread, endsUnheard })
  }
  const stopped = job.stopped !== 0
  // Nobody waits for the end of a program whose own timer sent it, however long it was queued on the way.
  const unheard = endsUnheard && info?.ownTimer !== true
  const sent: SignalInfo = unheard ? info ?? { signal, code: SI_USER } : { ...(info ?? { signal, code: SI_USER }), ownTimer: true }
  const taken = queued(kernel, process, thread, sent) ?? (actedAlone(kernel, process, signal) || post(kernel, process, thread, unheard, sent))
  if (stopped) resume(kernel, process)
  return taken
}

// A vfork child runs on its parent's thread, in its parent's memory: a handler run there now would be the child's. What
// is sent to the parent meanwhile waits, as it does under Linux, until the parent has its own state back (lend.ts).
const held = new WeakMap<Process, Array<() => void>>()

const lends = (process: Process): boolean => lendsOn(process) || [...process.threads.values()].some(isLent)

/** Delivers what waited while `process` lent its thread; the C library says when it has taken its state back. */
export function deliverHeld (process: Process): void {
  const waiting = lends(process) ? undefined : held.get(process)
  if (waiting === undefined) return
  held.delete(process)
  for (const send of waiting) send()
}

/**
 * Takes back a signal marked for a thread that computed and has not taken it, and sends it where one sent now would go:
 * a signal for the process to a thread that takes it, or to the process's queue, and one for this thread to its own.
 */
function takeBack (kernel: Kernel, thread: Thread, signal: number): void {
  const own = callerSignals(thread)
  const process = thread.borrowed ?? thread.process
  // What is marked on a lent thread and was not sent to the child is its parent's, and stays.
  if (thread.borrowed !== undefined && !own.delivering.some((info) => info.signal === signal)) return
  if (!thread.channel.withdrawSignal(signal)) return
  const found = own.delivering.filter((info) => info.signal === signal)
  for (const info of found) own.delivering.splice(own.delivering.indexOf(info), 1)
  const sent = found.length > 0 ? found : [{ signal, code: SI_USER }]
  if (own.forAll.delete(signal)) {
    for (const info of sent) deliver(kernel, process, signal, undefined, true, info)
    return
  }
  for (const info of sent) enqueue(own.queue, info)
  process.changed()
  stirSignalFiles(kernel, signal)
}

/** Drops what is queued, for the process or one of its threads, of the signals `ignored` names. */
export function discardPending (process: Process, ignored: (signal: number) => boolean): void {
  for (const queue of [processSignals(process).queue, ...[...process.threads.values()].map((thread) => threadSignals(thread).queue)]) {
    for (let i = queue.length - 1; i >= 0; i--) if (ignored((queue[i] as { signal: number }).signal)) queue.splice(i, 1)
  }
}

/** A thread has ended: what was sent to the whole process and marked on it goes to another, as it stays pending on Linux. */
export function leftUntaken (kernel: Kernel, thread: Thread): void {
  if (thread.process.status !== undefined || thread.process.threads.size === 0) return
  for (const signal of thread.channel.untakenSignals()) if (threadSignals(thread).forAll.has(signal)) takeBack(kernel, thread, signal)
}

/** Sets what the program on a thread blocks, and hands it what waited for that to change. */
export function setBlocked (kernel: Kernel, thread: Thread, blocked: bigint): void {
  const own = callerSignals(thread)
  const process = thread.borrowed ?? thread.process
  const before = own.blocked
  own.blocked = blocked & ~UNBLOCKABLE
  for (const signal of thread.channel.untakenSignals()) if (inSet(own.blocked & ~before, signal)) takeBack(kernel, thread, signal)
  for (const queue of [own.queue, processSignals(process).queue]) {
    for (let next = dequeue(queue, ~own.blocked); next !== undefined; next = dequeue(queue, ~own.blocked)) {
      deliver(kernel, process, next.signal, thread, true, next)
    }
  }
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
