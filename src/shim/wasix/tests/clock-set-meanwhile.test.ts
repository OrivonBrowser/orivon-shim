// Waits until a time of day, while somebody sets the computer's clock: each ends when that clock says so, within a second.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLOCK_WORDS } from '../clock-words.js'
import { untilRealtime, wallMs } from '../kernel/clock.js'
import { TimerFile } from '../kernel/events/timer-file.js'
import { Countdown } from '../kernel/posix-timers.js'
import { testCall } from './support/kernel-call.js'

const START = 1_800_000_000_000
const offsets = new SharedArrayBuffer(CLOCK_WORDS * 8)
const at = (seconds: number): bigint => BigInt(START + seconds * 1000) * 1_000_000n
const pass = async (seconds: number): Promise<void> => { await vi.advanceTimersByTimeAsync(seconds * 1000) }
/** The computer's clock is set `seconds` on, or back; no timer hears of it, and the steady clock goes on. */
const set = (seconds: number): void => { vi.setSystemTime(Date.now() + seconds * 1000) }

beforeEach(() => { vi.useFakeTimers({ now: START, toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] }) })
afterEach(() => { vi.useRealTimers() })

const WAITS: Array<[string, (over: () => void) => void]> = [
  ['a call', (over) => { void testCall().wait([], () => undefined, { until: untilRealtime(at(100), offsets) }).then(over) }],
  ['a timerfd', (over) => {
    const file = new TimerFile(0, false)
    file.set(START + 100_000, 0, wallMs(offsets))
    void file.read(testCall(), 8).then(over)
  }],
  ['a POSIX timer', (over) => { new Countdown(over).set(100_000, 0, wallMs(offsets)) }]
]

it.each(WAITS)('%s ends soon after the clock is set past its time', async (_, wait) => {
  const over = vi.fn()
  wait(over)
  await pass(10)
  set(3600)
  expect(over).not.toHaveBeenCalled()
  await pass(1.1)
  expect(over).toHaveBeenCalledTimes(1)
})

it.each(WAITS)('%s goes on where the clock is set back, until it is that time again', async (_, wait) => {
  const over = vi.fn()
  wait(over)
  await pass(10)
  set(-60)
  await pass(149)
  expect(over).not.toHaveBeenCalled()
  await pass(1.1)
  expect(over).toHaveBeenCalledTimes(1)
})

it.each(WAITS)('%s ends at its time where nobody sets the clock', async (_, wait) => {
  const over = vi.fn()
  wait(over)
  await pass(99.9)
  expect(over).not.toHaveBeenCalled()
  await pass(0.2)
  expect(over).toHaveBeenCalledTimes(1)
})

it('a timer that repeats from a time of day keeps to that clock, and says what is left by it', async () => {
  const file = new TimerFile(0, false)
  file.set(START + 10_000, 60_000, wallMs(offsets))
  await pass(11)
  set(-30)
  expect(file.setting().left).toBeCloseTo(89_000, -1)
  expect(file.readiness().readable).toBe(true)
})
