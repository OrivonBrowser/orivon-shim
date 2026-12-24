// Signals: sending them, the timer that repeats one, and what a program starts with ignored.

import { unsigned } from '../../../wasi/memory.js'
import { E } from '../errno.js'
import { absent, jobOf, living, parentPidOf, signalGroup } from '../jobs/groups.js'
import { deliver, setSignalTimer, SIGNAL_MOST } from '../signals.js'
import { SI_TKILL, SI_USER } from '../signal-state.js'
import type { Call, CallFamily } from '../types.js'
import { NEVER } from '../types.js'

/** What the first thread's `pthread_self` is, which `raise` and `pthread_kill` pass: the process's first thread. */
const FIRST_THREAD = 0x3fffffff
/** `__WASI_DISPOSITION_IGNORE`. */
const IGNORE = 1

const inRange = (signal: number): boolean => signal >= 0 && signal <= SIGNAL_MOST

/** 0 is the caller's group, -1 every process but the caller, another negative number the group of that number. */
function signalGroupNamed (call: Call, pid: number, signal: number): number {
  const source = { signal, code: SI_USER, pid: call.process.pid, uid: call.process.credentials.uid }
  if (pid === -1) {
    const others = living(call.kernel).filter((process) => process !== call.process)
    for (const process of others) deliver(call.kernel, process, signal, undefined, true, source)
    return others.length > 0 ? E.SUCCESS : E.SRCH
  }
  return signalGroup(call.kernel, pid === 0 ? jobOf(call.process).pgid : -pid, signal, call.process, source) ? E.SUCCESS : E.SRCH
}

export const signalsCalls: CallFamily = {
  callback_signal: (call) => {
    call.process.signals.handled = true
    return E.SUCCESS
  },
  proc_signals_sizes_get: (call, countPtr: number) => {
    call.memory.u32(countPtr, call.process.signals.ignored.size)
    return E.SUCCESS
  },
  // One (signal, disposition) pair of bytes each: what the program that started this one asked to be ignored.
  proc_signals_get: (call, tablePtr: number) => {
    const ignored = [...call.process.signals.ignored]
    const table = call.memory.bytes(tablePtr, ignored.length * 2)
    ignored.forEach((signal, index) => {
      table[index * 2] = signal
      table[index * 2 + 1] = IGNORE
    })
    return E.SUCCESS
  },
  // A pid of 0 or below names a process group.
  proc_signal: (call: Call, pid: number, signal: number) => {
    if (!inRange(signal)) return E.INVAL
    if (pid <= 0) return signalGroupNamed(call, pid, signal)
    const target = call.kernel.processes.get(unsigned(pid))
    if (target === undefined) {
      // The first program's parent is no process of the family, and is there as long as the program is: asked about, as a
      // program that watches its parent asks, it answers; signalled, it refuses.
      if (unsigned(pid) === parentPidOf(call.kernel, call.process)) return signal === 0 ? E.SUCCESS : E.PERM
      return E[absent(unsigned(pid))]
    }
    deliver(call.kernel, target, signal, undefined, true, { signal, code: SI_USER, pid: call.process.pid, uid: call.process.credentials.uid })
    return E.SUCCESS
  },
  proc_raise: (call, signal: number) => {
    if (!inRange(signal)) return E.INVAL
    deliver(call.kernel, call.process, signal, undefined, true, { signal, code: SI_TKILL, pid: call.process.pid, uid: call.process.credentials.uid })
    return E.SUCCESS
  },
  // A thread that is not there is answered with success, as in Wasmer.
  thread_signal: (call, tid: number, signal: number) => {
    if (!inRange(signal)) return E.INVAL
    const { process } = call
    // A vfork child has no thread of its own: the one it borrows is itself.
    const thread = process.threads.get(unsigned(tid)) ?? (unsigned(tid) === call.thread.tid ? call.thread : undefined)
    const info = { signal, code: SI_TKILL, pid: process.pid, uid: process.credentials.uid }
    if (thread !== undefined) deliver(call.kernel, process, signal, thread, true, info)
    else if (unsigned(tid) === FIRST_THREAD) deliver(call.kernel, process, signal, undefined, true, info)
    return E.SUCCESS
  },
  proc_raise_interval: (call, signal: number, interval: bigint, repeat: number) => {
    if (!inRange(signal)) return E.INVAL
    setSignalTimer(call.kernel, call.process, signal, interval, repeat !== 0)
    return E.SUCCESS
  },
  // The C library's default action ran for a signal and asks the process to end as one that signal killed.
  $signal_exit: (call, signal: number) => {
    call.kernel.endProcess(call.thread.process, { signal: inRange(signal) && signal > 0 ? signal : 6 })
    return NEVER
  }
}
