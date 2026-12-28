// The pause both WASI hosts wait on: its slices, and cancelling it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { delay, monotonicNs, pause, realtimeMs, realtimeNs } from '../time.js'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('the time of day', () => {
  it('follows the computer\'s clock when that has moved on since the page began, and elapsed time does not', () => {
    const later = Date.now() + 3_600_000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    expect(realtimeNs()).toBe(BigInt(later) * 1_000_000n)
    expect(monotonicNs()).toBeLessThan(3_000_000_000_000n)
  })

  it('reads the fraction of a millisecond from elapsed time', () => {
    const wall = Date.now()
    const elapsed = vi.spyOn(performance, 'now').mockReturnValue(wall - performance.timeOrigin - 0.001)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(wall - 1)
    realtimeNs()
    elapsed.mockReturnValue(wall - performance.timeOrigin + 0.25)
    clock.mockReturnValue(wall)
    expect(Number(realtimeNs() - BigInt(wall) * 1_000_000n)).toBeCloseTo(250_000, -4)
  })

  it('never goes back while the clock goes on, however far elapsed time has strayed from it', () => {
    const from = Date.now()
    let at = 0
    // The clock is corrected as it runs, so that it gains a hundredth on elapsed time, or loses one.
    for (const pace of [1.01, 0.99]) {
      const steps: number[] = []
      vi.spyOn(performance, 'now').mockImplementation(() => from - performance.timeOrigin + at)
      vi.spyOn(Date, 'now').mockImplementation(() => Math.floor(from + at * pace))
      let last = 0
      for (at = 0; at < 2000; at += 0.1) {
        const read = realtimeMs()
        expect(Math.abs(read - (from + at * pace))).toBeLessThanOrEqual(1.001)
        if (read < last) steps.push(at)
        last = read
      }
      expect(steps).toEqual([])
      vi.restoreAllMocks()
    }
  })
})

describe('pause', () => {
  it('settles once its time has passed, and a pause of zero yields once to the event loop', async () => {
    vi.useFakeTimers()
    let settled = false
    void pause(50).done.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(49)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    let yielded = false
    void delay(0).then(() => { yielded = true })
    expect(yielded).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(yielded).toBe(true)
  })

  it('takes a wait longer than setTimeout allows in slices', async () => {
    vi.useFakeTimers()
    let settled = false
    void pause(2 ** 31 + 4).done.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(2 ** 31 - 1)
    expect(settled).toBe(false)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(5)
    expect(settled).toBe(true)
  })

  it('clears its timer and settles at once when cancelled, in whichever slice it was', async () => {
    vi.useFakeTimers()
    const long = pause(2 ** 31 + 4)
    await vi.advanceTimersByTimeAsync(2 ** 31 - 1)
    expect(vi.getTimerCount()).toBe(1)
    long.cancel()
    expect(vi.getTimerCount()).toBe(0)
    await expect(long.done).resolves.toBeUndefined()
    long.cancel()
  })
})
