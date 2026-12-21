// The queue behind a port: first in, first out, in constant time per take, and it gives back every entry it holds.

import { describe, expect, it } from 'vitest'
import { Fifo } from '../fifo.js'

describe('Fifo', () => {
  it('takes entries in the order they went in, and answers undefined once empty', () => {
    const queue = new Fifo<number>()
    expect(queue.shift()).toBeUndefined()
    queue.push(1); queue.push(2); queue.push(3)
    expect(queue.length).toBe(3)
    expect([queue.shift(), queue.shift()]).toEqual([1, 2])
    queue.push(4)
    expect([queue.shift(), queue.shift(), queue.shift()]).toEqual([3, 4, undefined])
    expect(queue.length).toBe(0)
  })

  it('keeps its order through a long backlog and the cuts it makes along the way', () => {
    const queue = new Fifo<number>()
    for (let value = 0; value < 5000; value++) queue.push(value)
    for (let value = 0; value < 2500; value++) expect(queue.shift()).toBe(value)
    for (let value = 5000; value < 6000; value++) queue.push(value)
    expect(queue.length).toBe(3500)
    for (let value = 2500; value < 6000; value++) expect(queue.shift()).toBe(value)
    expect(queue.length).toBe(0)
  })

  it('gives back everything waiting, oldest first, and is empty afterwards', () => {
    const queue = new Fifo<string>()
    queue.push('a'); queue.push('b'); queue.push('c')
    queue.shift()
    expect(queue.drain()).toEqual(['b', 'c'])
    expect(queue.length).toBe(0)
    expect(queue.drain()).toEqual([])
    queue.push('d')
    expect(queue.shift()).toBe('d')
  })
})
