// `crypto.timingSafeEqual` (polyfills/crypto-timing-safe-equal.ts): every argument check, error and answer is Node's, shown
// by running both through the same calls.

import { timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import crypto, { timingSafeEqual } from '../crypto.js'
import { outcomeOf } from './support/crypto-outcome.js'

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)
const shared = (...values: number[]): Uint8Array => { const view = new Uint8Array(new SharedArrayBuffer(values.length)); view.set(values); return view }

/** Every kind of argument the function can be given, and several it must refuse. */
const ARGUMENTS: Record<string, () => unknown> = {
  'Buffer 1 2': () => Buffer.from([1, 2]),
  'Buffer 1 3': () => Buffer.from([1, 3]),
  'Buffer 1 2 3': () => Buffer.from([1, 2, 3]),
  'Uint8Array 1 2': () => bytes(1, 2),
  'a view into the middle of a buffer': () => bytes(9, 1, 2, 9).subarray(1, 3),
  'ArrayBuffer 1 2': () => bytes(1, 2).buffer,
  'ArrayBuffer 1 3': () => bytes(1, 3).buffer,
  'SharedArrayBuffer 1 2': () => shared(1, 2).buffer,
  'Uint8Array on a SharedArrayBuffer': () => shared(1, 2),
  'DataView 1 2': () => new DataView(bytes(1, 2).buffer),
  'Uint16Array [1, 2], the bytes 1 0 2 0': () => Uint16Array.of(1, 2),
  'Uint8Array 1 0 2 0': () => bytes(1, 0, 2, 0),
  'Float64Array [1]': () => Float64Array.of(1),
  'an empty Uint8Array': () => new Uint8Array(0),
  'an empty ArrayBuffer': () => new ArrayBuffer(0),
  'a string': () => 'ab',
  'a number': () => 1,
  'null': () => null,
  'undefined': () => undefined,
  'an object': () => ({}),
  'an array of numbers': () => [1, 2],
  'a function': () => function named () {},
  'a symbol': () => Symbol('s'),
  'an object that says it is an ArrayBuffer': () => ({ [Symbol.toStringTag]: 'ArrayBuffer', byteLength: 2 })
}

describe('crypto.timingSafeEqual', () => {
  it('answers, and fails, as Node does for every pair of arguments', () => {
    const names = Object.keys(ARGUMENTS)
    for (const first of names) {
      for (const second of names) {
        const shim = outcomeOf(() => timingSafeEqual((ARGUMENTS[first] as () => never)(), (ARGUMENTS[second] as () => never)()))
        const node = outcomeOf(() => nodeTimingSafeEqual((ARGUMENTS[first] as () => never)(), (ARGUMENTS[second] as () => never)()))
        expect(shim, `${first} against ${second}`).toEqual(node)
      }
    }
  })

  it('is true for equal bytes and false when a single byte differs, whichever byte', () => {
    const base = Uint8Array.from({ length: 64 }, (_, at) => at)
    expect(timingSafeEqual(base, base.slice())).toBe(true)
    for (let at = 0; at < base.length; at++) {
      const other = base.slice()
      other[at] = (other[at] as number) ^ 0x80
      expect(timingSafeEqual(base, other), `byte ${String(at)}`).toBe(false)
    }
  })

  it('names the argument and says nothing of what it received, and says the length of the buffers apart', () => {
    expect(outcomeOf(() => timingSafeEqual('ab' as never, bytes(1)))).toEqual({
      threw: { constructor: 'TypeError', name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "buf1" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.' }
    })
    expect(outcomeOf(() => timingSafeEqual(bytes(1), 'ab' as never)).threw?.message).toContain('"buf2"')
    expect(outcomeOf(() => timingSafeEqual(bytes(1), bytes(1, 2))).threw).toMatchObject({ constructor: 'RangeError', code: 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH', message: 'Input buffers must have the same byte length' })
  })

  it('takes no declared arguments, as Node\'s binding does, and is the same function by name and by default export', () => {
    expect(timingSafeEqual.length).toBe(nodeTimingSafeEqual.length)
    expect(crypto.timingSafeEqual).toBe(timingSafeEqual)
  })
})
