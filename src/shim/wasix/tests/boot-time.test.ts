// A process's start time is told from the moment the computer started (/proc/<pid>/stat, /proc/stat btime): that moment
// must be one number for the kernel's life, or a program that keys a process by its pid and start time loses it.
import { describe, expect, it, vi } from 'vitest'
import { bootSecond, bootTime, uptimeSeconds } from '../kernel/vfs/made/machine.js'

describe('the moment the computer started', () => {
  it('does not move, in the Worker\'s first second or after', () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      const kernel = { options: { started: performance.timeOrigin - 7000 } }
      const first = bootTime(kernel)
      expect(first).toBe(performance.timeOrigin - 7000)
      for (let i = 0; i < 40; i++) { vi.advanceTimersByTime(50); expect(bootTime(kernel)).toBe(first) }
      expect(uptimeSeconds(kernel)).toBeCloseTo(9, 1)
      expect(uptimeSeconds({ options: { started: undefined } })).toBeGreaterThan(1)
      // An hour the computer slept is not in its uptime, and is in the date it started, as on Linux.
      const second = bootSecond(kernel)
      vi.setSystemTime(Date.now() + 3_600_000)
      expect(bootSecond(kernel) - second).toBe(3600)
      expect(uptimeSeconds(kernel)).toBeCloseTo(9, 1)
    } finally {
      vi.useRealTimers()
    }
  })
})
