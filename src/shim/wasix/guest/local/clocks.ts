// Clocks, randomness and yielding: answered without the kernel.

import { Errno } from '../../../wasi/errno.js'
import { realtimeMs } from '../../../wasi/time.js'
import { startedOf } from '../../clock-words.js'
import { E } from '../../errno.js'
import { latestWords, neverBack, STEADY, WALL } from '../../latest-time.js'
import type { LocalFamily } from '../types.js'
import { yielding } from './yields.js'

const REALTIME = 0
const MONOTONIC = 1
const PROCESS_CPUTIME = 2
const THREAD_CPUTIME = 3
/** Linux's numbers for the clocks WASI has none for; each reads as one of the two above. */
const MONOTONIC_LIKE: ReadonlySet<number> = new Set([4, 6, 7, 9])
const REALTIME_LIKE: ReadonlySet<number> = new Set([5, 8, 11])
/** The coarse clocks tick 250 times a second, as on a common Linux. */
const COARSE: ReadonlySet<number> = new Set([5, 6])
const COARSE_NS = 4_000_000n
/** The most `crypto.getRandomValues` fills at once. */
const RANDOM_CHUNK = 65536

/** Milliseconds, fractions kept, as nanoseconds without losing digits. */
function nanoseconds (milliseconds: number): bigint {
  const whole = Math.floor(milliseconds)
  return BigInt(whole) * 1_000_000n + BigInt(Math.floor((milliseconds - whole) * 1e6))
}

/** A negative id as `clock_getcpuclockid` (low bits 2) and `pthread_getcpuclockid` (6) make one. */
const processor = (id: number): boolean => id < 0 && id > -0x2000000 && ((id & 7) === 2 || (id & 7) === 6)

export const clocksFunctions: LocalFamily = (guest) => {
  // The monotonic clock, from the computer's start. Every Worker shares it: its own origin plus its own time since.
  const origin = performance.timeOrigin - startedOf(guest.run.clockOffsets)
  const now = (): number => origin + performance.now()

  const yields = yielding(guest)

  // What `clock_time_set` added, in nanoseconds: an offset for this process, not the machine's clock (the reference's way).
  const offsets = new BigInt64Array(guest.run.clockOffsets)
  const latest = new BigInt64Array(guest.run.clockLatest ?? latestWords())
  const wall = (): bigint => nanoseconds(realtimeMs())
  const steady = (): bigint => nanoseconds(now())
  const read = (id: number): bigint | undefined => {
    if (id === REALTIME) return neverBack(latest, WALL, wall)
    if (id === MONOTONIC) return neverBack(latest, STEADY, steady)
    // Time on the engine less time blocked (cpu-time.ts).
    if (id === PROCESS_CPUTIME) return nanoseconds(guest.cpu.total())
    if (id === THREAD_CPUTIME) return nanoseconds(guest.cpu.thread(guest.run.cpuSlot))
    // Another thread's or process's processor time cannot be read: the program's stands for it.
    if (processor(id)) return nanoseconds(guest.cpu.total())
    return undefined
  }
  const offsetOf = (id: number): bigint => id >= 0 && id <= THREAD_CPUTIME ? Atomics.load(offsets, id) : 0n
  const known = (id: number): number | undefined => MONOTONIC_LIKE.has(id) ? MONOTONIC : REALTIME_LIKE.has(id) ? REALTIME : undefined

  return {
    clock_time_get: (id: number, _precision: bigint, resultPtr: number) => {
      // A loop that reads the clock may make no other call: its signals and new libraries are taken here.
      guest.attend()
      guest.memory.bytes(resultPtr, 8)
      const as = known(id) ?? id
      const time = read(as)
      if (time === undefined) return E.INVAL
      const value = BigInt.asUintN(64, time + offsetOf(as))
      guest.memory.u64(resultPtr, COARSE.has(id) ? value - value % COARSE_NS : value)
      return Errno.SUCCESS
    },
    clock_time_set: (id: number, time: bigint) => {
      const at = id >= REALTIME && id <= THREAD_CPUTIME ? read(id) : undefined
      if (at === undefined) return E.INVAL
      Atomics.store(offsets, id, BigInt.asIntN(64, time - at))
      return Errno.SUCCESS
    },
    clock_res_get: (id: number, resultPtr: number) => {
      if (id < 0 ? !processor(id) : id > THREAD_CPUTIME && known(id) === undefined) return E.INVAL
      guest.memory.u64(resultPtr, COARSE.has(id) ? COARSE_NS : 1n)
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
      yields()
      return Errno.SUCCESS
    }
  }
}
