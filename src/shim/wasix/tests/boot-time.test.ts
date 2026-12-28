// A process's start time is told from the moment the computer started (/proc/<pid>/stat, /proc/stat btime): that moment
// must be one number for the kernel's life, or a program that keys a process by its pid and start time loses it.
import { describe, expect, it, vi } from 'vitest'
import { bootTime, uptimeSeconds } from '../kernel/vfs/made/machine.js'

describe('the moment the computer started', () => {
  it('does not move, in the Worker\'s first second or after', () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      const first = bootTime()
      for (let i = 0; i < 40; i++) { vi.advanceTimersByTime(50); expect(bootTime()).toBe(first) }
      expect(uptimeSeconds()).toBeGreaterThan(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
