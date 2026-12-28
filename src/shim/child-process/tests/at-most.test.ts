import { describe, expect, it } from 'vitest'
import { atMost } from '../at-most.js'

describe('atMost', () => {
  it('keeps the order and never runs more than the limit at once', async () => {
    let running = 0
    let peak = 0
    const got = await atMost(3, Array.from({ length: 20 }, (_, at) => at), async (item) => {
      peak = Math.max(peak, ++running)
      await new Promise((resolve) => { setTimeout(resolve, item % 3) })
      running--
      return item * 2
    })
    expect(peak).toBe(3)
    expect(got).toEqual(Array.from({ length: 20 }, (_, at) => at * 2))
  })

  it('passes a failure on, and takes an empty list', async () => {
    await expect(atMost(2, [1, 2, 3], async (item) => { if (item === 2) throw new Error('no') })).rejects.toThrow('no')
    await expect(atMost(2, [], async () => 1)).resolves.toEqual([])
  })
})
