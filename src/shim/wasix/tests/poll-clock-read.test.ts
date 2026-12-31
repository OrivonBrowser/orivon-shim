// A poll until a time of day whose time has come tells of that clock, however the next readings of the clock differ from the one that ended the wait.
import { expect, it, vi } from 'vitest'
import { CLOCK_WORDS } from '../clock-words.js'
import { poll } from '../kernel/waiting/poll.js'
import { testCall } from './support/kernel-call.js'

const TIME = 1_800_000_000_000
const readings = vi.hoisted(() => ({ left: [] as number[] }))
vi.mock('../../wasi/time.js', async (original) => ({ ...await original<object>(), realtimeMs: () => TIME - (readings.left.shift() ?? 0.5) }))

it('answers the clock that ended the wait where the next readings are a hair behind it', async () => {
  const call = Object.assign(testCall(), { process: { clockOffsets: new SharedArrayBuffer(CLOCK_WORDS * 8) } })
  const [subscription, event, count] = [call.place(48), call.place(32), call.place(4)]
  call.memory.bytes(subscription, 48).fill(0)
  call.memory.u64(subscription + 24, BigInt(TIME) * 1_000_000n)
  call.memory.u16(subscription + 40, 1)
  // Not yet at the first look and as the timer is set; there as it fires; then a little less each time.
  readings.left = [20, 20, 0, 0.1, 0.2, 0.3, 0.4]
  await poll(call, subscription, event, 1, count)
  expect(call.memory.readU32(count)).toBe(1)
})
