// The address a program names for the word its loops look at is checked before the kernel writes there.

import { describe, expect, it } from 'vitest'
import { nudge } from '../kernel/signals.js'
import type { Thread } from '../kernel/types.js'

const threadAt = (preemptWord: number): { thread: Thread, words: Int32Array } => {
  const rawMemory = new WebAssembly.Memory({ initial: 1 })
  return { thread: { channel: { preemptWord }, process: { rawMemory } } as unknown as Thread, words: new Int32Array(rawMemory.buffer) }
}

describe('the preemption word', () => {
  it('is set where the program put it', () => {
    const { thread, words } = threadAt(16)
    nudge(thread)
    expect(words[4]).toBe(1)
  })

  it('is left alone, with no error, at an address that is no multiple of four', () => {
    const { thread, words } = threadAt(17)
    expect(() => nudge(thread)).not.toThrow()
    expect(words.every((word) => word === 0)).toBe(true)
  })
})
