// The signals of a thread lent to a vfork child (calls/fork.ts). Its handlers run on the thread it borrows, out of a table
// of its own, so the parent takes nothing on that thread from the loan until its C library says it has its actions and
// mask back, which is later than the call that ends the loan: what was marked on the thread and is the parent's waits as
// what is sent to it then does (deliver, signals.ts), and what was marked for the child goes with the child.

import { jobOf } from './jobs/groups.js'
import { callerSignals, threadSignals, SI_USER, type SignalInfo } from './signal-state.js'
import { deliver } from './signals.js'
import type { Kernel, Process, Thread } from './types.js'

const returning = new WeakSet<Thread>()

/** Whether the parent may not yet run a handler on this thread. */
export const isLent = (thread: Thread): boolean => thread.borrowed !== undefined || returning.has(thread)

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
  const { process } = thread
  thread.channel.lend(true)
  // Only a library that says when it has its state back is waited for.
  if (!jobOf(process).signals.saysAfterVfork) {
    thread.borrowed = child
    return
  }
  const own = threadSignals(thread)
  const waiting = withdraw(thread, own.delivering)
  thread.borrowed = child
  for (const info of waiting) deliver(kernel, process, info.signal, own.forAll.delete(info.signal) ? undefined : thread, true, info)
}

/** The child has left the thread, by exec or exit: what it had not yet taken stays with it, and is gone with it. */
export function giveBack (kernel: Kernel, thread: Thread): void {
  const child = thread.borrowed
  if (child === undefined) return
  const waits = jobOf(thread.process).signals.saysAfterVfork
  const childs = waits ? withdraw(thread, callerSignals(thread).delivering) : []
  thread.borrowed = undefined
  thread.channel.lend(false)
  if (waits) returning.add(thread)
  for (const info of childs) deliver(kernel, child, info.signal, undefined, true, info)
}

/** The C library of this thread has said what its own actions and mask are. */
export function takenBack (thread: Thread): void { returning.delete(thread) }
