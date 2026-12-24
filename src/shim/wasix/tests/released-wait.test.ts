import { describe, expect, it } from 'vitest'
import { discardFile, onReleased } from '../kernel/descriptors.js'
import type { OpenFile } from '../kernel/types.js'

describe('a close', () => {
  it('is not done before what runs at release is', async () => {
    const order: string[] = []
    const file = { release: () => { order.push('released') } } as unknown as OpenFile
    onReleased(file, async () => { await Promise.resolve(); order.push('removed') })
    await discardFile(file)
    expect(order).toEqual(['removed', 'released'])
  })
})
