import { describe, expect, it } from 'vitest'
import { GuestMemory } from '../memory.js'

describe('the view of a program\'s memory', () => {
  for (const shared of [false, true]) {
    it(`is one until the memory grows, and then sees all of it (${shared ? 'shared' : 'its own'})`, () => {
      const real = new WebAssembly.Memory({ initial: 1, maximum: 4, shared })
      const memory = new GuestMemory()
      memory.bind(real)
      memory.u32(8, 7)
      expect(memory.view).toBe(memory.view)
      real.grow(1)
      memory.u32(65_536 + 8, 9)
      expect([memory.readU32(8), memory.readU32(65_536 + 8), memory.view.byteLength]).toEqual([7, 9, 131_072])
    })
  }
})
