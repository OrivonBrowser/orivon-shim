// The signals of a thread lent to a vfork child (calls/fork.ts). Its handlers run on the thread it borrows, out of a table
// of its own, so the parent takes nothing on that thread from the loan until its C library says it has its actions and
// mask back, which is later than the call that ends the loan: what was marked on the thread and is the parent's waits as
// what is sent to it then does (deliver, signals.ts), and what was marked for the child goes with the child.

import { jobOf } from './jobs/groups.js'
import { beginLent, callerSignals, SI_USER, type SignalInfo } from './signal-state.js'
import { deliver } from './signals.js'
import type { Kernel, Process, Thread } from './types.js'

const returning = new WeakSet<Thread>()
/** Which vfork child had the thread before the one it lent it to in turn. */
const before = new WeakMap<Process, Process>()
/** The vfork children whose thread another has, or that have it back and have not yet said that they have their state. */
const waiting = new WeakSet<Process>()

/** Whether the parent may not yet run a handler on this thread. */
export const isLent = (thread: Thread): boolean => thread.borrowed !== undefined || returning.has(thread)

/** Whether a vfork child has lent the thread it borrows to one of its own. */
export const lendsOn = (child: Process): boolean => waiting.has(child)

/** Takes what is marked on the thread and not yet taken off its channel, each with what is known of it. */
function withdraw (thread: Thread, noted: SignalInfo[]): SignalInfo[] {
  return thread.channel.untakenSignals().flatMap((signal) => {
    if (!thread.channel.withdrawSignal(signal)) return []
    const found = noted.filter((info) => info.signal === signal)
    for (const info of found) noted.splice(noted.indexOf(info), 1)
    return found.length > 0 ? found : [{ signal, code: SI_USER }]
  })
}

export function lend (kernel: Kernel, thread: Thread, child: Process): void {
  const lender = thread.borrowed ?? thread.process
  const nested = lender !== thread.process
  thread.channel.lend(true)
  beginLent(child, callerSignals(thread).blocked)
  if (nested) before.set(child, lender)
  // Only a library that says when it has its state back is waited for.
  if (!jobOf(lender).signals.saysAfterVfork) {
    thread.borrowed = child
    return
  }
  const own = callerSignals(thread)
  const marked = withdraw(thread, own.delivering)
  thread.borrowed = child
  if (nested) waiting.add(lender)
  for (const info of marked) deliver(kernel, lender, info.signal, own.forAll.delete(info.signal) || nested ? undefined : thread, true, info)
}

/** The child has left the thread, by exec or exit: what it had not yet taken stays with it, and is gone with it. */
export function giveBack (kernel: Kernel, thread: Thread): void {
  const child = thread.borrowed
  if (child === undefined) return
  const lender = before.get(child)
  const waits = jobOf(lender ?? thread.process).signals.saysAfterVfork
  const childs = waits ? withdraw(thread, callerSignals(thread).delivering) : []
  before.delete(child)
  thread.borrowed = lender
  if (lender === undefined) {
    thread.channel.lend(false)
    if (waits) returning.add(thread)
  }
  for (const info of childs) deliver(kernel, child, info.signal, undefined, true, info)
}

/** The C library has said what the actions and mask are of the program this thread runs now. */
export function takenBack (thread: Thread): void {
  if (thread.borrowed === undefined) returning.delete(thread)
  else waiting.delete(thread.borrowed)
}
