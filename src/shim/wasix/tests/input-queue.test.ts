// What a source that pushes input faster than it is read waits for.

import { describe, expect, it, vi } from 'vitest'
import { InputQueue } from '../kernel/input.js'

describe('the input held for a program', () => {
  it('says when the program has taken some, so that a source held back goes on', () => {
    const queue = new InputQueue()
    queue.push(new Uint8Array(8))
    const told = vi.fn()
    queue.onChange(told)
    queue.take(4)
    expect(told).toHaveBeenCalledTimes(1)
    queue.take(0)
    expect(told).toHaveBeenCalledTimes(1)
  })
})
