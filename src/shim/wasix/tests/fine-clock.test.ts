// Waits on a futex for some milliseconds on a system whose clock ends them late (kernel/fine-clock.ts). The clock here is the
// test's, so that every system shows what only Windows does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { createChannel, GuestChannel, KernelChannel } from '../channel.js'
import { CpuTimes, createCpuTimes } from '../cpu-time.js'
import { E } from '../errno.js'
import { futexFunctions } from '../guest/local/futex.js'
import type { Guest } from '../guest/types.js'
import { FineClock } from '../kernel/fine-clock.js'

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

const WORD = 64
const TIMEOUT = 128
const WOKEN = 160

/** A thread whose waits end `late` ms after their time. */
function thread (late: () => number): { readonly wait: (ms: number) => void, readonly asked: string[], readonly kernel: KernelChannel } {
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(Atomics, 'wait').mockImplementation(((_words: unknown, _index: unknown, _value: unknown, limit: number) => { now += limit + late(); return 'timed-out' }) as typeof Atomics.wait)
  const raw = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })
  const memory = new GuestMemory()
  memory.bind(raw)
  const buffer = createChannel()
  const asked: string[] = []
  const guest = {
    run: { memory: raw, cpuSlot: 0 }, cpu: new CpuTimes(createCpuTimes()), memory, channel: new GuestChannel(buffer, () => {}), attend: () => {},
    call: (name: string) => { asked.push(name); return E.SUCCESS }
  } as unknown as Guest
  const futex = (futexFunctions(guest) as unknown as { futex_wait: (...args: number[]) => number }).futex_wait
  const view = new DataView(raw.buffer)
  return {
    asked,
    kernel: new KernelChannel(buffer),
    wait: (ms) => {
      view.setUint8(TIMEOUT, 1)
      view.setBigUint64(TIMEOUT + 8, BigInt(ms * 1e6), true)
      expect(futex(WORD, 0, TIMEOUT, WOKEN)).toBe(E.SUCCESS)
      expect(view.getUint8(WOKEN)).toBe(0)
    }
  }
}

describe('a short wait', () => {
  it('that ends a step of the clock late is told to the kernel, and one that ends in time or lasts long is not', () => {
    let late = 15
    const { wait, asked, kernel } = thread(() => late)
    wait(1)
    expect(asked).toEqual(['$clock'])
    wait(40)
    expect(asked).toHaveLength(1)
    late = 1.2
    wait(1)
    wait(20)
    expect(asked).toHaveLength(1)
    // The kernel sees that they go on; the long one is none of them.
    expect(kernel.shortWaits).toBe(3)
  })
})

describe('the fine clock', () => {
  beforeEach(() => { vi.useFakeTimers() })

  it('is held by a timer due within 32 ms for as long as short waits go on, and a second more', () => {
    let waits = 0
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const clock = new FineClock(() => waits)
    expect(vi.getTimerCount()).toBe(0)
    clock.hold()
    clock.hold()
    for (let ms = 0; ms < 3000; ms += 10) {
      waits++
      vi.advanceTimersByTime(10)
      expect(vi.getTimerCount()).toBe(1)
    }
    expect(Math.max(...timers.mock.calls.map(([, ms]) => ms as number))).toBeLessThan(32)
    vi.advanceTimersByTime(900)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(300)
    expect(vi.getTimerCount()).toBe(0)
    clock.hold()
    expect(vi.getTimerCount()).toBe(1)
    clock.close()
    expect(vi.getTimerCount()).toBe(0)
  })
})
