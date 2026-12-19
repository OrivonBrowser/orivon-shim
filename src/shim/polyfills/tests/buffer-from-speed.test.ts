// `Buffer.from` runs on almost every network and stream path, and asks first whether its argument is an ArrayBuffer. The
// brand check of an ArrayBuffer throws for anything else, and a throw costs microseconds, so a view, a Buffer or an array
// (what nearly every call passes) must be told apart without one. Throws are counted, not calls timed: a clock decides nothing on a loaded machine.

import { Buffer as NodeBuffer } from 'node:buffer'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'

type BufferClass = typeof Buffer

afterEach(() => { vi.restoreAllMocks() })

/** The `buffer-node` module evaluated again over a class of its own, its brand getters being the counting ones the test installed first. */
async function countedClass (): Promise<{ PageClass: BufferClass, thrown: () => number }> {
  const require = createRequire(import.meta.url)
  const path = require.resolve('buffer/')
  const evaluated = require.cache[path]
  delete require.cache[path]
  const { Buffer: PageClass } = require('buffer/') as { Buffer: BufferClass }
  require.cache[path] = evaluated

  let thrown = 0
  const counting = (real: () => number) => function (this: unknown): number {
    try { return real.call(this) } catch (error) { thrown++; throw error }
  }
  const arrayBufferGetter = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!
  const sharedGetter = Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')!.get!
  vi.spyOn(ArrayBuffer.prototype, 'byteLength', 'get').mockImplementation(counting(arrayBufferGetter as () => number))
  vi.spyOn(SharedArrayBuffer.prototype, 'byteLength', 'get').mockImplementation(counting(sharedGetter as () => number))
  vi.resetModules()
  const { installNodeBuffer } = await import('../buffer-node.js')
  installNodeBuffer(PageClass as unknown as Parameters<typeof installNodeBuffer>[0])
  return { PageClass, thrown: () => thrown }
}

describe('Buffer.from and the brand checks', () => {
  it('tells a view, a Buffer and an array from an ArrayBuffer without a throwing brand check', async () => {
    const { PageClass, thrown } = await countedClass()
    const bytes = new Uint8Array(64).fill(7)
    const buffer = PageClass.alloc(64, 7)
    for (const value of [bytes, buffer, [1, 2, 3], new Uint16Array(4), new DataView(new ArrayBuffer(4))]) {
      const before = thrown()
      const made = PageClass.from(value as never)
      expect(thrown() - before, String(value)).toBe(0)
      expect(made.toString('hex')).toBe(NodeBuffer.from(value as never).toString('hex'))
    }
    expect(PageClass.from(bytes)).toEqual(PageClass.alloc(64, 7))
    expect(PageClass.from([1, 2, 3])).toEqual(PageClass.from('010203', 'hex'))
  })

  it('still takes an ArrayBuffer, a SharedArrayBuffer and an object that is neither, with no throw for the first', async () => {
    const { PageClass, thrown } = await countedClass()
    const backing = new Uint8Array([1, 2, 3, 4]).buffer
    expect(PageClass.from(backing, 1, 2)).toEqual(PageClass.from([2, 3]))
    expect(PageClass.from(backing).buffer).toBe(backing)
    expect(thrown()).toBe(0)
    const shared = new SharedArrayBuffer(4)
    expect(PageClass.from(shared).buffer).toBe(shared)
    expect(PageClass.from({ type: 'Buffer', data: [9, 8] } as never)).toEqual(PageClass.from([9, 8]))
    expect(PageClass.from({ length: 2, 0: 5, 1: 6 })).toEqual(PageClass.from([5, 6]))
    expect(() => PageClass.from(Object.create(ArrayBuffer.prototype) as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
  })
})
