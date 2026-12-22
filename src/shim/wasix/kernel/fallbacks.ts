// The answers the kernel gives to a call that no part of it has claimed, so that a program can start: the part that owns
// each call takes it over by answering it in `calls/`.

import type { CallFunction } from './types.js'
import { NEVER } from './types.js'
import { E } from './errno.js'
import { Gone } from './call.js'

export const fallbackCalls: Readonly<Record<string, CallFunction>> = {
  proc_exit2: (call, code: number) => {
    call.kernel.endProcess(call.process, { code: code >>> 0 })
    return NEVER
  },
  callback_signal: (call) => {
    call.process.signals.handled = true
    return E.SUCCESS
  },
  proc_signals_sizes_get: (call, countPtr: number) => {
    call.memory.u32(countPtr, 0)
    return E.SUCCESS
  },
  proc_signals_get: () => E.SUCCESS,
  'thread-spawn': (call, start: number) => {
    try {
      return call.kernel.startThread(call.process, { kind: 'thread', start }).tid
    } catch (error) {
      if (error instanceof Gone) return NEVER
      return -E.AGAIN
    }
  },
  thread_exit: (call) => {
    call.kernel.endThread(call.thread)
    return NEVER
  }
}
