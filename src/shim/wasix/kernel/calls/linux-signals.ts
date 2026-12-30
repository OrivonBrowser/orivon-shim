// The signal calls of Linux the C library makes: what a thread blocks, what waits queued, sending with information,
// and waiting for a signal. A `sigset_t` is 64 bits, signal 1 the lowest; a `siginfo_t` is as the headers lay it out.

import { timersOf } from '../posix-timers.js'
import { unsigned } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import { absent } from '../jobs/groups.js'
import { deliver, setBlocked, SIGNAL_MOST } from '../signals.js'
import {
  callerSignals, dequeue, inSet, processSignals, queuedSet, SI_TKILL, UNBLOCKABLE, type SignalInfo
} from '../signal-state.js'
import type { Call, Process } from '../types.js'
import type { LinuxCalls } from './linux.js'

/** What the first thread's `pthread_self` is: the process's first thread. */
const FIRST_THREAD = 0x3fffffff
const SIGINFO_BYTES = 128
/** `si_signo` 0, `si_code` 8, and the union at 16: pid or timer id 16, uid or overrun 20, value or status 24. */
const INFO = { SIGNO: 0, CODE: 8, PID: 16, UID: 20, VALUE: 24 } as const
const SIG_BLOCK = 0
const SIG_UNBLOCK = 1
const SIG_SETMASK = 2

export function writeInfo (call: Call, at: number, info: SignalInfo): void {
  if (at === 0) return
  call.memory.bytes(at, SIGINFO_BYTES).fill(0)
  call.memory.u32(at + INFO.SIGNO, info.signal)
  call.memory.u32(at + INFO.CODE, info.code >>> 0)
  call.memory.u32(at + INFO.PID, info.timer ?? info.band ?? info.pid ?? 0)
  // A blocked timer signal gathers overruns while it waits, so the count is read as it is taken.
  const overrun = info.timer === undefined ? info.overrun : timersOf(call.kernel, call.process).posix.get(info.timer)?.overrun ?? info.overrun
  call.memory.u32(at + INFO.UID, overrun ?? info.fd ?? info.uid ?? 0)
  call.memory.u32(at + INFO.VALUE, (info.value ?? 0) >>> 0)
}

function readInfo (call: Call, at: number, signal: number): SignalInfo {
  return {
    signal,
    code: call.memory.readU32(at + INFO.CODE) | 0,
    pid: call.memory.readU32(at + INFO.PID),
    uid: call.memory.readU32(at + INFO.UID),
    value: call.memory.readU32(at + INFO.VALUE)
  }
}

const number = (value: bigint): number => Number(BigInt.asIntN(64, value))
const pointer = (value: bigint): number => unsigned(Number(BigInt.asIntN(32, value)))

function processOf (call: Call, pid: number): Process {
  const found = call.kernel.processes.get(pid)
  if (found === undefined) throw fail(E.SRCH)
  return found
}

/** `rt_sigqueueinfo` takes a thread's number too, which names its process. */
function signalled (call: Call, pid: number): Process {
  return call.kernel.processes.get(pid) ?? (call.process.threads.has(pid) ? call.process : processOf(call, pid))
}

/** `rt_sigprocmask`: what this thread blocks, and what it blocked before. */
function mask (call: Call, how: bigint, set: bigint, old: bigint): number {
  const { thread } = call
  const before = callerSignals(thread).blocked
  if (old !== 0n) call.memory.u64(pointer(old), before)
  if (set === 0n) return 0
  processSignals(thread.borrowed ?? thread.process).saysMasks = true
  const given = call.memory.readU64(pointer(set))
  const change = number(how)
  if (change !== SIG_BLOCK && change !== SIG_UNBLOCK && change !== SIG_SETMASK) return -E.INVAL
  const next = change === SIG_BLOCK ? before | given : change === SIG_UNBLOCK ? before & ~given : given
  setBlocked(call.kernel, thread, next)
  return 0
}

/**
 * `rt_sigtimedwait`. A set size of 0 is the C library asking what came with the signal it is delivering: it answers how
 * many more of that number are queued, or EAGAIN.
 */
async function timedwait (call: Call, set: bigint, info: bigint, timeout: bigint, size: bigint): Promise<number> {
  const { thread, process } = call
  const own = callerSignals(thread)
  const wanted = call.memory.readU64(pointer(set)) & ~UNBLOCKABLE
  const at = pointer(info)
  if (size === 0n) {
    const first = dequeue(own.delivering, wanted)
    if (first === undefined) return -E.AGAIN
    writeInfo(call, at, first)
    return own.delivering.filter((one) => one.signal === first.signal).length
  }
  let until: number | undefined
  if (timeout !== 0n) {
    const from = pointer(timeout)
    const seconds = Number(BigInt.asIntN(64, call.memory.readU64(from)))
    const nanoseconds = call.memory.readU32(from + 8) | 0
    if (seconds < 0 || nanoseconds < 0 || nanoseconds >= 1e9) return -E.INVAL
    until = performance.now() + seconds * 1000 + nanoseconds / 1e6
  }
  const shared = processSignals(process).queue
  const take = (): SignalInfo | undefined => dequeue(own.queue, wanted) ?? dequeue(shared, wanted)
  let found = take()
  if (found === undefined && (until === undefined || until > performance.now())) {
    own.awaited = wanted
    try {
      found = await call.wait([process], take, until === undefined ? {} : { until })
    } finally {
      own.awaited = 0n
    }
  }
  if (found === undefined) return -E.AGAIN
  writeInfo(call, at, found)
  return found.signal
}

function refuseForged (code: number): void {
  if (code >= 0 || code === SI_TKILL) throw fail(E.PERM)
}

/** `rt_sigqueueinfo` and `rt_tgsigqueueinfo`: a signal with the information its sender wrote. */
function queue (call: Call, pid: number, tid: number | undefined, signal: number, info: bigint): number {
  if (signal < 0 || signal > SIGNAL_MOST) return -E.INVAL
  // Sending a process what looks like the kernel's own or a `kill` is judged before whether it is there.
  if (tid === undefined && pid !== call.process.pid && info !== 0n) refuseForged(call.memory.readU32(pointer(info) + INFO.CODE) | 0)
  // The number of a thread of the program's own stands for the program, as Linux takes it.
  if (!call.kernel.processes.has(pid) && (tid !== undefined || !call.process.threads.has(pid))) return -E[absent(pid)]
  const target = tid === undefined ? signalled(call, pid) : processOf(call, pid)
  let thread
  if (tid !== undefined) {
    thread = target.threads.get(tid) ?? (tid === FIRST_THREAD ? [...target.threads.values()][0] : undefined)
    if (thread === undefined) return -E.SRCH
  }
  if (signal === 0) return 0
  const sent = readInfo(call, pointer(info), signal)
  // Only a program itself may send what looks like the kernel's own or a `kill`.
  if (target !== call.process) refuseForged(sent.code)
  return deliver(call.kernel, target, signal, thread, true, sent) ? 0 : -E.AGAIN
}

/** The `siginfo_t` a program hands to `pidfd_send_signal`: it names the same signal, and another program takes no forged one. */
export function sentInfo (call: Call, at: number, signal: number, target: Process): SignalInfo {
  if ((call.memory.readU32(at + INFO.SIGNO) | 0) !== signal) throw fail(E.INVAL)
  const sent = readInfo(call, at, signal)
  if (target !== call.process) refuseForged(sent.code)
  return sent
}

export const linuxSignals: LinuxCalls = {
  // `rt_sigaction`: the library keeps the handlers, and says of SIGCHLD alone whether children are to be reaped.
  134: (call, signal, ignored, noWait) => {
    if (number(signal) === 17) processSignals(call.process).reaps = ignored !== 0n || noWait !== 0n
    return 0
  },
  135: (call, how, set, old) => mask(call, how, set, old),
  136: (call, set) => {
    const own = callerSignals(call.thread)
    const held = queuedSet(own.queue, processSignals(call.process).queue)
    const marked = call.thread.channel.untakenSignals().filter((signal) => inSet(own.blocked, signal))
    call.memory.u64(pointer(set), held | marked.reduce((all, signal) => all | (1n << BigInt(signal - 1)), 0n))
    return 0
  },
  137: (call, set, info, timeout, size) => timedwait(call, set, info, timeout, size),
  138: (call, pid, signal, info) => queue(call, number(pid), undefined, number(signal), info),
  240: (call, pid, tid, signal, info) => queue(call, number(pid), number(tid), number(signal), info)
}
