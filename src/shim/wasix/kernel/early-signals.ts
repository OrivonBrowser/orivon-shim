// What is sent to a child before it can take it. A fork's child has its parent's handlers on Linux from its first
// instruction; here its C library registers them again as the last step of its fork, and until then a signal would meet
// the default action or be dropped. The signals the child catches wait for the first call it makes after that
// registration, then arrive in order. A vfork child has the handlers in the memory it shares, so what it catches goes
// to the thread it borrows at once and runs before its exec; what it blocks waits and stays pending over that. A signal the child
// neither catches, blocks nor ignores does not come here: it takes its default action at once.

import { jobOf } from './jobs/groups.js'
import type { WaitingSignal } from './jobs/state.js'
import { isBlocked, isHandled, isIgnored } from './jobs/stop.js'
import { SIGNAL_GRACE_MS } from './limits.js'
import { deliver, endsUntaken, postSignal } from './signals.js'
import { callerSignals, enqueue, noteDelivering, processSignals } from './signal-state.js'
import type { Kernel, Process, Thread } from './types.js'

export interface Early {
  /** A vfork child: it runs on its parent's thread, and no call of its own makes it ready. */
  readonly borrowed: boolean
  /** It has made a call, so one that then makes none is computing, not starting. */
  started: boolean
  /** It has registered its handlers: its next call finds them in place. */
  registered: boolean
  readonly held: WaitingSignal[]
  timer?: ReturnType<typeof setTimeout>
  /** Looks for a registered child that waits without having made a call. */
  look?: ReturnType<typeof setTimeout>
}

/** For a child of a program that told the kernel it handles signals, so the child's C library will too. */
export function holdUntilReady (child: Process, borrowed: boolean): void {
  processSignals(child).early = { borrowed, started: borrowed, registered: false, held: [] }
  child.cleanups.add(() => { takeEarly(child) })
}

/** Ends the holding and answers what was held, oldest first. */
export function takeEarly (process: Process): WaitingSignal[] {
  const state = processSignals(process)
  const { early } = state
  if (early === undefined) return []
  clearTimeout(early.timer)
  clearTimeout(early.look)
  delete state.early
  return early.held
}

/**
 * Before `name` is served for `thread`: the first call after the registration takes what waited. An exec does not, as
 * what is pending is the new program's.
 */
export function readyAt (kernel: Kernel, thread: Thread, name: string): void {
  const early = processSignals(thread.process).early
  if (early === undefined) return
  early.started = true
  if (name === 'callback_signal') {
    early.registered = true
    if (early.held.length > 0) lookForWait(kernel, thread.process, early)
    return
  }
  if (!early.registered || name.startsWith('proc_exec')) return
  release(kernel, thread.process)
}

function release (kernel: Kernel, process: Process): void {
  for (const one of takeEarly(process)) deliver(kernel, process, one.signal, one.thread, one.endsUnheard, one)
}

/** How often a registered child that holds signals is looked at. */
const LOOK_MS = 10

/**
 * A registered child may wait for the very signal that is held without a call of its own: `pause` sleeps on a futex, in
 * the program. Once it is seen waiting, its fork is over and it takes what was held.
 */
function lookForWait (kernel: Kernel, process: Process, early: Early): void {
  if (early.look !== undefined) return
  early.look = setTimeout(() => {
    delete early.look
    if (processSignals(process).early !== early) return
    if (jobOf(process).stopped === 0 && threadsOf(process).some((thread) => thread.waiting)) release(kernel, process)
    else lookForWait(kernel, process, early)
  }, LOOK_MS)
}

/** The threads a child runs on: its own, or the one its parent lends it, which that may have borrowed itself. */
function threadsOf (process: Process): Thread[] {
  let owner = process.parent
  while (owner !== undefined && owner.threads.size === 0) owner = owner.parent
  const lent = [...owner?.threads.values() ?? []].filter((thread) => thread.borrowed === process)
  return [...process.threads.values(), ...lent]
}

/** Ends a child that only computes while a signal that ends a program waits for it, so that `kill` always ends. */
function endUnlessReady (kernel: Kernel, process: Process, early: Early, signal: number): void {
  early.timer = setTimeout(() => {
    delete early.timer
    // A stopped program takes nothing until SIGCONT, which sends it here again.
    if (processSignals(process).early !== early || jobOf(process).stopped !== 0) return
    const busy = threadsOf(process).some((thread) => !thread.waiting && thread.channel.read() !== undefined)
    if (!early.started || busy) endUnlessReady(kernel, process, early, signal)
    else kernel.endProcess(process, { signal })
  }, SIGNAL_GRACE_MS)
}

/** Keeps a signal for a child that is not ready for it, and answers true. */
export function heldUntilReady (kernel: Kernel, process: Process, waiting: WaitingSignal): boolean {
  const early = processSignals(process).early
  if (early === undefined) return false
  if (isIgnored(process, waiting.signal)) return true
  const [lent] = early.borrowed ? threadsOf(process) : []
  if (lent !== undefined && isHandled(process, waiting.signal) && !isBlocked(process, waiting.signal)) {
    if (!noteDelivering(callerSignals(lent), waiting, lent.channel.isPending(waiting.signal))) return false
    postSignal(lent, waiting.signal)
    return true
  }
  enqueue(early.held, waiting)
  if (early.registered) lookForWait(kernel, process, early)
  if (early.timer === undefined && waiting.endsUnheard && endsUntaken(waiting.signal)) {
    endUnlessReady(kernel, process, early, waiting.signal)
  }
  return true
}
