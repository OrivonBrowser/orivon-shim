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

  return {
    clock_time_get: (id: number, _precision: bigint, resultPtr: number) => {
      guest.memory.bytes(resultPtr, 8)
      let time: number
      if (id === REALTIME || id === MONOTONIC) time = now()
      // The processor time of a program cannot be read here: the time it has existed stands for it.
      else if (id === PROCESS_CPUTIME) time = now() - guest.run.startedAt
      else if (id === THREAD_CPUTIME) time = now() - threadStarted
      else return E.INVAL
      guest.memory.u64(resultPtr, nanoseconds(time))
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
