// A program's wall clock is the computer's, in the guest that answers it and in the kernel that times waits by it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { clocksFunctions } from '../guest/local/clocks.js'
import { clockReadsMs, fromMonotonic, fromRealtime, offsetMs } from '../kernel/clock.js'

afterEach(() => { vi.restoreAllMocks() })

/** The computer's clock an hour past the page's own elapsed time, as after a sleep. */
function anHourOn (): number {
  const later = Date.now() + 3_600_000
  vi.spyOn(Date, 'now').mockReturnValue(later)
  return later
}

/** What `clock_time_get` answers a program for one clock, in whole milliseconds. */
function guestReads (id: number): number {
  let answer = 0n
  const guest = { attend: () => {}, memory: { bytes: () => {}, u64: (_at: number, value: bigint) => { answer = value } }, run: { clockOffsets: new SharedArrayBuffer(32) } }
  const read = (clocksFunctions(guest as never) as unknown as { clock_time_get: (id: number, precision: bigint, at: number) => number }).clock_time_get
  expect(read(id, 0n, 0)).toBe(0)
  return Number(answer / 1_000_000n)
}

describe('a program\'s clocks', () => {
  it('reads the computer\'s time as the wall clock, and elapsed time as the steady one', () => {
    const later = anHourOn()
    expect(guestReads(0)).toBe(later)
    expect(later - guestReads(1)).toBeGreaterThan(3_000_000)
  })

  it('times a wait until a time of day, and a timer\'s, by the same clock', () => {
    const later = anHourOn()
    expect(clockReadsMs(0)).toBe(later)
    expect(later - clockReadsMs(1)).toBeGreaterThan(3_000_000)
    expect(fromRealtime(BigInt(later + 5_000) * 1_000_000n, new SharedArrayBuffer(32)) - performance.now()).toBeCloseTo(5_000, -2)
  })

  it('times a wait until a moment by the clock the program set, not by the computer\'s', () => {
    const offsets = new SharedArrayBuffer(32)
    // An hour ahead on the wall clock, two on the steady one.
    new BigInt64Array(offsets).set([3_600_000_000_000n, 7_200_000_000_000n])
    const wall = BigInt(Date.now() + 3_600_000 + 5_000) * 1_000_000n
    expect(fromRealtime(wall, offsets) - performance.now()).toBeCloseTo(5_000, -2)
    const steady = BigInt(Math.round(performance.timeOrigin + performance.now()) + 7_200_000 + 5_000) * 1_000_000n
    expect(fromMonotonic(steady, offsets) - performance.now()).toBeCloseTo(5_000, -2)
  })

  it('counts what was set on a clock for the clocks that read as it', () => {
    const offsets = new SharedArrayBuffer(32)
    new BigInt64Array(offsets).set([1_000_000n, 2_000_000n, 3_000_000n, 4_000_000n])
    expect([0, 5, 8, 11].map((clock) => offsetMs(offsets, clock))).toEqual([1, 1, 1, 1])
    expect([1, 4, 6, 7, 9].map((clock) => offsetMs(offsets, clock))).toEqual([2, 2, 2, 2, 2])
    expect([2, 3, 10].map((clock) => offsetMs(offsets, clock))).toEqual([3, 4, 0])
  })
})
