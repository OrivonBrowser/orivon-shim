// Signals: sending them, the timer that repeats one, and what a program starts with ignored.

import { unsigned } from '../../../wasi/memory.js'
import { E } from '../errno.js'
import { deliver, setSignalTimer, signalFromProgram, SIGNAL_MOST } from '../signals.js'
import type { Call, CallFamily } from '../types.js'
import { NEVER } from '../types.js'

/** What the first thread's `pthread_self` is, which `raise` and `pthread_kill` pass: the process's first thread. */
const FIRST_THREAD = 0x3fffffff
/** `__WASI_DISPOSITION_IGNORE`. */
const IGNORE = 1

const inRange = (signal: number): boolean => signal >= 0 && signal <= SIGNAL_MOST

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
  // A pid of 0 or below names a process group, which there is none of: it succeeds and does nothing, as in Wasmer.
  proc_signal: (call: Call, pid: number, signal: number) => {
    if (!inRange(signal)) return E.INVAL
    if (pid <= 0) return E.SUCCESS
    const target = call.kernel.processes.get(unsigned(pid))
    if (target === undefined) return E.SRCH
    signalFromProgram(call.kernel, target, signal)
    return E.SUCCESS
  },
  proc_raise: (call, signal: number) => {
    if (!inRange(signal)) return E.INVAL
    deliver(call.kernel, call.process, signal)
    return E.SUCCESS
  },
  // A thread that is not there is answered with success, as in Wasmer.
  thread_signal: (call, tid: number, signal: number) => {
    if (!inRange(signal)) return E.INVAL
    const { process } = call
    const thread = process.threads.get(unsigned(tid))
    if (thread !== undefined) deliver(call.kernel, process, signal, thread)
    else if (unsigned(tid) === FIRST_THREAD) deliver(call.kernel, process, signal)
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
