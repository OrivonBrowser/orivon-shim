// Threads: starting, ending, joining and pausing them.

import { PathError } from '../../../wasi/fds.js'
import { unsigned } from '../../../wasi/memory.js'
import { Gone, live } from '../call.js'
import { E, fail } from '../errno.js'
import type { KernelThread } from '../process.js'
import { threadSignals } from '../signal-state.js'
import { NEVER, type Call, type CallFamily, type Thread } from '../types.js'
import { affinityOf } from './linux-sched.js'

/** `__wasi_thread_start_t`: the top of the new stack first, its size near the end. */
const STACK_TOP = 0
const STACK_SIZE = 56
const START_BYTES = 64
/** The most a thread that yields is held at once: what it looks at may change without a call. */
const YIELD_MS = 1

/** How long a thread waits for the room of programs that are ending, and between two looks. */
const ENDING_MS = 12_000
const LOOK_MS = 20

/** The thread, or its refusal: at once, unless what stands in its way is on its way out. */
async function startedSoon (call: Call, start: number): Promise<Thread> {
  for (const began = Date.now(); ;) {
    // Asked before: what comes free while it is tried is there the next time.
    const soon = call.kernel.roomSoon
    try {
      const thread = call.kernel.startThread(call.process, { kind: 'thread', start })
      // A new thread has its maker's processors and blocks what its maker blocks: given before its first call is heard.
      ;(thread as KernelThread).affinity = { set: affinityOf(call, 0) }
      threadSignals(thread).blocked = threadSignals(call.thread).blocked
      return thread
    } catch (error) {
      if (!soon || (error as Partial<PathError>).errno !== E.AGAIN || Date.now() - began > ENDING_MS) throw error
    }
    await new Promise((resolve) => { setTimeout(resolve, LOOK_MS) })
    live(call)
  }
}

/**
 * Starts a thread from the struct at `startPtr`, which `wasi_thread_start` reads in the new thread. Returns as soon as
 * the thread has a number: its Worker loads on its own.
 */
async function spawn (call: Call, startPtr: number): Promise<number> {
  const exported = call.process.program.info.exports
  if (!exported.some((entry) => entry.kind === 'function' && entry.name === 'wasi_thread_start')) throw fail(E.NOTCAPABLE)
  const start = unsigned(startPtr)
  call.memory.bytes(start, START_BYTES)
  if (call.memory.readU32(start + STACK_SIZE) > call.memory.readU32(start + STACK_TOP)) throw fail(E.INVAL)
  return (await startedSoon(call, start)).tid
}

async function spawnInto (call: Call, startPtr: number, tidPtr: number): Promise<number> {
  // Checked first, so a bad pointer starts no thread nobody would know the number of.
  call.memory.bytes(tidPtr, 4)
  call.memory.u32(tidPtr, await spawn(call, startPtr))
  return E.SUCCESS
}

export const threadsCalls: CallFamily = {
  /** The older form answers the number itself, or an errno as a negative one. */
  async 'thread-spawn' (call: Call, startPtr: number): Promise<number | typeof NEVER> {
    try {
      return await spawn(call, startPtr)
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

  /** What it waits for, a thread or a file, comes from the browser, which gets no processor where threads that yield hold them all. */
  async $yield (call: Call): Promise<number> {
    const { kernel, thread } = call
    return await call.wait([kernel.progress], () => kernel.owed(thread) ? undefined : E.SUCCESS, { until: performance.now() + YIELD_MS }) ?? E.AGAIN
  },

  $clock (call: Call): number {
    call.kernel.fineClock.hold()
    return E.SUCCESS
  },

  async thread_sleep (call: Call, duration: bigint): Promise<number> {
    const nanoseconds = Number(BigInt.asUintN(64, duration))
    if (nanoseconds > 0) await call.wait([], () => undefined, { until: performance.now() + nanoseconds / 1e6 })
    return E.SUCCESS
  }
}
