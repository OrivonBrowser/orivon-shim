// What the host keeps of signals beside the bit that is pending in a thread's channel: what each thread blocks, what
// waits blocked for a thread or for the whole process, and what is known of who sent each one. A thread whose C library
// never says what it blocks blocks nothing here, and keeps the blocked ones itself.

import type { Early } from './early-signals.js'
import type { Process, Thread } from './types.js'

/** `siginfo_t`, as far as the host knows it. */
export interface SignalInfo {
  readonly signal: number
  readonly code: number
  readonly pid?: number
  readonly uid?: number
  /** `si_value`, or for SIGCHLD `si_status`. */
  readonly value?: number
  /** The signal of an open file: what happened, as `poll` bits, and the descriptor it was asked for on. */
  readonly band?: number
  readonly fd?: number
  /** A timer's signal: its number and how many expirations it stands for beyond one. */
  readonly timer?: number
  readonly overrun?: number
  /** Sent by a timer the program armed: it ends no program for staying untaken. */
  readonly ownTimer?: boolean
}

export const SI_USER = 0
export const SI_QUEUE = -1
export const SI_TIMER = -2
export const SI_TKILL = -6
export const CLD_EXITED = 1
export const CLD_KILLED = 2
export const CLD_DUMPED = 3
export const CLD_STOPPED = 5
export const CLD_CONTINUED = 6

/** The first real-time signal a program may use: each one sent is kept, and in order. */
const FIRST_REALTIME = 32
/** The most signals one queue holds, as a limit on queued signals does. */
export const QUEUE_MOST = 1024

export interface ThreadSignals {
  /** A bit for each blocked signal, signal 1 the lowest. */
  blocked: bigint
  /** What `sigtimedwait` waits for now. */
  awaited: bigint
  /** Blocked, and sent to this thread. */
  readonly queue: SignalInfo[]
  /** Marked in the channel and not yet asked about. */
  readonly delivering: SignalInfo[]
  /** Those of the marked ones that were sent to the whole process: another thread's, should this one not take them. */
  readonly forAll: Set<number>
}

export interface ProcessSignalState {
  /** Blocked by every thread, or waited for: whoever unblocks or waits takes it. */
  readonly queue: SignalInfo[]
  /** The C library says what each thread blocks, so the mask it reports for the whole process is only its last caller's. */
  saysMasks?: boolean
  /** SIGCHLD is ignored or has SA_NOCLDWAIT: a child that ends is gone at once. */
  reaps: boolean
  /** Set while an exec has no thread: what the new program's first one will block. */
  execBlocked?: bigint | undefined
  /** A child not yet able to take what is sent to it. */
  early?: Early
}

const threads = new WeakMap<Thread, ThreadSignals>()
const processes = new WeakMap<Process, ProcessSignalState>()
const lent = new WeakMap<Process, ThreadSignals>()

const fresh = (blocked: bigint): ThreadSignals => ({ blocked, awaited: 0n, queue: [], delivering: [], forAll: new Set() })

export function threadSignals (thread: Thread): ThreadSignals {
  let state = threads.get(thread)
  if (state === undefined) threads.set(thread, state = fresh(0n))
  return state
}

/**
 * What the program on a thread blocks and has queued. A vfork child has its own, begun with its parent's mask: what it
 * sets or takes leaves the thread it borrows, and a vfork child that lent it on, as they were.
 */
export function callerSignals (thread: Thread): ThreadSignals {
  const child = thread.borrowed
  if (child === undefined) return threadSignals(thread)
  let state = lent.get(child)
  if (state === undefined) lent.set(child, state = fresh(threadSignals(thread).blocked))
  return state
}

/** Begins what a vfork child has of its own, with the mask of the one that made it. */
export function beginLent (child: Process, blocked: bigint): void { lent.set(child, fresh(blocked)) }

export function processSignals (process: Process): ProcessSignalState {
  let state = processes.get(process)
  if (state === undefined) processes.set(process, state = { queue: [], reaps: false })
  return state
}

/**
 * Notes what comes with a signal about to be marked for a thread. One not yet marked has no delivery under way, so what
 * is left of an earlier one of a standard signal, which a plain handler never asked for, goes.
 */
export function noteDelivering (own: ThreadSignals, info: SignalInfo, marked: boolean): boolean {
  if (!marked && info.signal < FIRST_REALTIME) {
    for (let at = own.delivering.length - 1; at >= 0; at--) if (own.delivering[at]?.signal === info.signal) own.delivering.splice(at, 1)
  }
  return enqueue(own.delivering, info)
}

export const bit = (signal: number): bigint => 1n << BigInt(signal - 1)
export const inSet = (set: bigint, signal: number): boolean => signal > 0 && (set & bit(signal)) !== 0n
/** SIGKILL and SIGSTOP can never be blocked. */
export const UNBLOCKABLE = bit(9) | bit(19)

/** Adds to a queue, where one of a standard signal stands for every repeat of it. False when the queue is full. */
export function enqueue<T extends SignalInfo> (queue: T[], info: T): boolean {
  const same = info.signal < FIRST_REALTIME ? queue.findIndex((one) => one.signal === info.signal) : -1
  // One that somebody waits for takes the place of the program's own timer's.
  if (same >= 0) {
    if (queue[same]?.ownTimer === true && info.ownTimer !== true) queue[same] = info
    return true
  }
  if (queue.length >= QUEUE_MOST) return false
  queue.push(info)
  return true
}

/** How many real-time signals wait in these queues: what `RLIMIT_SIGPENDING` bounds. */
export function queuedRealtime (queues: ReadonlyArray<readonly SignalInfo[]>): number {
  return queues.reduce((count, queue) => count + queue.filter((info) => info.signal >= FIRST_REALTIME).length, 0)
}

/** Whether a send of `info` is past the limit: only a real-time signal that is not `kill`'s is refused. */
export const pastPendingLimit = (info: SignalInfo, queues: ReadonlyArray<readonly SignalInfo[]>, limit: bigint): boolean =>
  info.signal >= FIRST_REALTIME && info.code !== SI_USER && BigInt(queuedRealtime(queues)) >= limit

/** Takes the lowest numbered signal of `set` from a queue, the oldest of that number. */
export function dequeue (queue: SignalInfo[], set: bigint): SignalInfo | undefined {
  let at = -1
  queue.forEach((info, index) => {
    if (inSet(set, info.signal) && (at < 0 || info.signal < (queue[at] as SignalInfo).signal)) at = index
  })
  return at < 0 ? undefined : queue.splice(at, 1)[0]
}

export function queuedSet (...queues: ReadonlyArray<readonly SignalInfo[]>): bigint {
  return queues.flat().reduce((set, info) => set | bit(info.signal), 0n)
}
