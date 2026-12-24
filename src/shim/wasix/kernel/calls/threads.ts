// Threads: starting, ending, joining and pausing them.

import { PathError } from '../../../wasi/fds.js'
import { unsigned } from '../../../wasi/memory.js'
import { Gone } from '../call.js'
import { E, fail } from '../errno.js'
import { threadSignals } from '../signal-state.js'
import { NEVER, type Call, type CallFamily } from '../types.js'

/** `__wasi_thread_start_t`: the top of the new stack first, its size near the end. */
const STACK_TOP = 0
const STACK_SIZE = 56
const START_BYTES = 64

/**
 * Starts a thread from the struct at `startPtr`, which `wasi_thread_start` reads in the new thread. Returns as soon as
 * the thread has a number: its Worker loads on its own.
 */
function spawn (call: Call, startPtr: number): number {
  const exported = call.process.program.info.exports
  if (!exported.some((entry) => entry.kind === 'function' && entry.name === 'wasi_thread_start')) throw fail(E.NOTCAPABLE)
  const start = unsigned(startPtr)
  call.memory.bytes(start, START_BYTES)
  if (call.memory.readU32(start + STACK_SIZE) > call.memory.readU32(start + STACK_TOP)) throw fail(E.INVAL)
  const thread = call.kernel.startThread(call.process, { kind: 'thread', start })
  // A new thread blocks what its maker blocks.
  threadSignals(thread).blocked = threadSignals(call.thread).blocked
  return thread.tid
}

function spawnInto (call: Call, startPtr: number, tidPtr: number): number {
  // Checked first, so a bad pointer starts no thread nobody would know the number of.
  call.memory.bytes(tidPtr, 4)
  call.memory.u32(tidPtr, spawn(call, startPtr))
  return E.SUCCESS
}

export const threadsCalls: CallFamily = {
  /** The older form answers the number itself, or an errno as a negative one. */
  'thread-spawn' (call: Call, startPtr: number): number | typeof NEVER {
    try {
      return spawn(call, startPtr)
    } catch (error) {
      if (error instanceof Gone) return NEVER
      if (error instanceof PathError) return -error.errno
      if (error instanceof RangeError) return -E.FAULT
      return -E.AGAIN
    }
  },

  thread_spawn: spawnInto,
  thread_spawn_v2: spawnInto,

  /** A thread that is not there has ended. Joining oneself waits until a signal, as in Wasmer. */
  async thread_join (call: Call, tid: number): Promise<number> {
    const thread = call.process.threads.get(unsigned(tid))
    if (thread !== undefined) await call.wait([thread], () => thread.ended ? true : undefined)
    return E.SUCCESS
  },

  /** The code is left over from an older form and ignored: the last thread to end gives its process code 0. */
  thread_exit (call: Call): typeof NEVER {
    call.kernel.endThread(call.thread)
    return NEVER
  },

  async thread_sleep (call: Call, duration: bigint): Promise<number> {
    const nanoseconds = Number(BigInt.asUintN(64, duration))
    if (nanoseconds > 0) await call.wait([], () => undefined, { until: performance.now() + nanoseconds / 1e6 })
    return E.SUCCESS
  }
}
