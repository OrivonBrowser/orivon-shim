// Clocks, randomness and yielding: answered without the kernel.

import { Errno } from '../../../wasi/errno.js'
import { E } from '../../errno.js'
import type { LocalFamily } from '../types.js'

const REALTIME = 0
const MONOTONIC = 1
const PROCESS_CPUTIME = 2
const THREAD_CPUTIME = 3
/** The most `crypto.getRandomValues` fills at once. */
const RANDOM_CHUNK = 65536

/** Milliseconds, fractions kept, as nanoseconds without losing digits. */
function nanoseconds (milliseconds: number): bigint {
  const whole = Math.floor(milliseconds)
  return BigInt(whole) * 1_000_000n + BigInt(Math.floor((milliseconds - whole) * 1e6))
}

export const clocksFunctions: LocalFamily = (guest) => {
  const threadStarted = performance.timeOrigin + performance.now()
  // Every Worker shares this: its own origin plus its own time since. It never goes back.
  const now = (): number => performance.timeOrigin + performance.now()

  // What `clock_time_set` added, in nanoseconds: an offset for this process, not the machine's clock (the reference's way).
  const offsets = new BigInt64Array(guest.run.clockOffsets)
  const read = (id: number): bigint | undefined => {
    // The processor time of a program cannot be read here: the time it has existed stands for it.
    if (id === REALTIME || id === MONOTONIC) return nanoseconds(now())
    if (id === PROCESS_CPUTIME) return nanoseconds(now() - guest.run.startedAt)
    if (id === THREAD_CPUTIME) return nanoseconds(now() - threadStarted)
    return undefined
  }

  return {
    clock_time_get: (id: number, _precision: bigint, resultPtr: number) => {
      // A loop that reads the clock may make no other call: its signals and new libraries are taken here.
      guest.attend()
      guest.memory.bytes(resultPtr, 8)
      const time = read(id)
      if (time === undefined) return E.INVAL
      guest.memory.u64(resultPtr, BigInt.asUintN(64, time + Atomics.load(offsets, id)))
      return Errno.SUCCESS
    },
    clock_time_set: (id: number, time: bigint) => {
      const at = read(id)
      if (at === undefined) return E.INVAL
      Atomics.store(offsets, id, BigInt.asIntN(64, time - at))
      return Errno.SUCCESS
    },
    clock_res_get: (id: number, resultPtr: number) => {
      if (id < REALTIME || id > THREAD_CPUTIME) return E.INVAL
      guest.memory.u64(resultPtr, 1n)
      return Errno.SUCCESS
    },
    random_get: (ptr: number, length: number) => {
      const view = guest.memory.bytes(ptr, length)
      // getRandomValues refuses a view over a shared memory.
      const chunk = new Uint8Array(Math.min(view.length, RANDOM_CHUNK))
      for (let at = 0; at < view.length; at += chunk.length) {
        const part = chunk.subarray(0, view.length - at)
        crypto.getRandomValues(part)
        view.set(part, at)
      }
      return Errno.SUCCESS
    },
    sched_yield: () => {
      guest.attend()
      return Errno.SUCCESS
    }
  }
}
