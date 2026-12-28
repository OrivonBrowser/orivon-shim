// Printing a long typed array lists none of its elements' names, which the engine makes one string each and refuses past
// a number: what Node prints of a large `Buffer` is printed here too, and at once.

import { inspect as nodeInspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { Buffer } from '../polyfills/buffer.js'
import { inspect } from '../polyfills/util.js'

const SIZE = 20 * 1024 * 1024

describe('a typed array too long to list', () => {
  it('is inspected as Node inspects it', () => {
    const bytes = new Uint8Array(SIZE)
    const started = Date.now()
    expect(inspect(bytes)).toBe(nodeInspect(bytes))
    expect(inspect({ body: bytes })).toBe(nodeInspect({ body: bytes }))
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('is printed as a Buffer too', () => {
    const started = Date.now()
    const text = inspect(Buffer.alloc(SIZE))
    expect(text).toMatch(/^<Buffer 00 00 .* more bytes>$/)
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('keeps its symbol properties, and a short one its named ones', () => {
    const long = Object.assign(new Uint8Array(70000), { [Symbol.for('kept')]: 1 })
    expect(inspect(long)).toBe(nodeInspect(long))
    const short = Object.assign(new Uint8Array(4), { named: 2 })
    expect(inspect(short)).toBe(nodeInspect(short))
  })
})
