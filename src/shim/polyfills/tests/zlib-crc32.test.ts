// `zlib.crc32`, held to Node 24.11.1's answers and errors beside it: strings and every kind of view, the running
// `value`, and each argument Node refuses with the words it refuses in.

import { describe, expect, it } from 'vitest'
import nodeZlib from 'node:zlib'
import shim, { crc32 } from '../zlib.js'

/** Deterministic bytes that are not all alike: a linear congruential stream. */
function sample (length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  let state = 12345
  for (let at = 0; at < length; at++) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    bytes[at] = state >>> 24
  }
  return bytes
}

/** What a call answers or throws, as the pieces an app can tell apart. */
function outcome (call: () => unknown): unknown {
  try {
    return call()
  } catch (error) {
    const { name, code, message } = error as { name: string, code: string, message: string }
    return { threw: [error instanceof Error, name, code, message] }
  }
}

/** A resizable `ArrayBuffer`: the TypeScript library the build targets predates the constructor option and `resize`. */
type ResizableBuffer = ArrayBuffer & { resize: (length: number) => void }
const resizableBuffer = (length: number, maxByteLength: number): ResizableBuffer =>
  new (ArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => ResizableBuffer)(length, { maxByteLength })

const same = (...args: unknown[]): void => {
  expect(outcome(() => (crc32 as (...a: unknown[]) => unknown)(...args))).toEqual(outcome(() => (nodeZlib.crc32 as (...a: unknown[]) => unknown)(...args)))
}

describe('zlib.crc32 answers as Node does', () => {
  it('is the CRC-32 of the standard check string, and of nothing', () => {
    expect(crc32('123456789')).toBe(0xCBF43926)
    expect(crc32('')).toBe(0)
    expect(crc32(new Uint8Array(0))).toBe(0)
    expect(crc32('hello')).toBe(907060870)
  })

  it('answers Node\'s number for strings of every width, lone surrogates included', () => {
    for (const text of ['a', 'hello world', 'héllo € 😀', '\ud800', 'a\udc00b', '\u0000\u0001', 'x'.repeat(1000), '€'.repeat(333)]) same(text)
  })

  it('answers Node\'s number for every length of bytes around the eight it reads at a time', () => {
    const bytes = sample(100)
    for (let length = 0; length <= 40; length++) same(bytes.subarray(0, length))
    same(bytes)
  })

  it('answers Node\'s number for a megabyte, in one call and in pieces', () => {
    const bytes = sample(1_000_000)
    same(bytes)
    let running = 0
    for (let at = 0; at < bytes.length; at += 4096) running = crc32(bytes.subarray(at, at + 4096), running)
    expect(running).toBe(nodeZlib.crc32(bytes))
  })

  it('reads the bytes a view covers, whatever its kind, offset or length', () => {
    const buffer = sample(64).buffer
    for (const view of [
      new Uint8Array(buffer), new Uint8Array(buffer, 3, 21), new Uint8ClampedArray(buffer, 1, 9), new Int8Array(buffer, 5),
      new Uint16Array(buffer, 2, 7), new Int32Array(buffer, 4, 3), new Float32Array(buffer, 8, 2), new Float64Array(buffer, 16, 3),
      new BigInt64Array(buffer, 8, 2), new BigUint64Array(buffer), new DataView(buffer), new DataView(buffer, 5, 17), Buffer.from(buffer, 7, 11)
    ]) {
      same(view)
      expect(crc32(view)).toBe(nodeZlib.crc32(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)))
    }
  })

  it('reads a view of a shared buffer, and of a resizable one at its size now', () => {
    const shared = new Uint8Array(new SharedArrayBuffer(10))
    shared.set(sample(10))
    same(shared)
    const resizable = resizableBuffer(4, 16)
    const tracking = new Uint8Array(resizable)
    tracking.set(sample(4))
    same(tracking)
    resizable.resize(12)
    new Uint8Array(resizable).set(sample(12))
    same(tracking)
    resizable.resize(3)
    same(tracking)
  })

  it('answers the value it was given for a view that no longer covers a byte, and 0 for a detached one', () => {
    const resizable = resizableBuffer(8, 16)
    const fixed = new Uint8Array(resizable, 4, 4)
    const dataView = new DataView(resizable, 4, 4)
    resizable.resize(6)
    for (const value of [undefined, 0, 5, 0xFFFFFFFF]) {
      same(fixed, value)
      same(dataView, value)
    }
    const detached = new ArrayBuffer(4)
    const typed = new Uint8Array(detached)
    const viewed = new DataView(detached)
    structuredClone(detached, { transfer: [detached] })
    for (const value of [undefined, 0, 5]) {
      same(typed, value)
      same(viewed, value)
    }
    expect([crc32(typed, 5), crc32(viewed, 5), crc32(fixed, 5)]).toEqual([0, 0, 5])
  })

  it('continues from the value it is given, as Node does', () => {
    expect(crc32('world', crc32('hello ')) === crc32('hello world')).toBe(true)
    for (const value of [undefined, 0, 1, 2, 255, 65536, 3000000000, 2 ** 31, 2 ** 32 - 1]) {
      same('a', value)
      same(sample(31), value)
      same('', value)
    }
    expect(crc32('', 5)).toBe(5)
  })

  it('takes a value of -0 as 0, where Node\'s own check lets it reach an assertion that ends the process', () => {
    expect(crc32('a', -0)).toBe(crc32('a', 0))
  })
})

describe('zlib.crc32 refuses as Node does', () => {
  it('names the data it does not take, in Node\'s words', () => {
    for (const data of [undefined, null, 5, true, 5n, Symbol('x'), {}, [1, 2], new ArrayBuffer(4), new SharedArrayBuffer(4), new String('hello'), () => 1, new Map()]) same(data)
    same()
    const thrown = outcome(() => crc32(5)) as { threw: unknown[] }
    expect(thrown.threw).toEqual([true, 'TypeError', 'ERR_INVALID_ARG_TYPE', 'The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received type number (5)'])
  })

  it('names the value it does not take, in Node\'s words', () => {
    for (const value of [null, '5', true, 5n, {}, new Number(5), [], () => 1, Symbol('x'), -1, -0.5, 2 ** 32, 2 ** 32 + 1, 2 ** 40, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, 1e21]) {
      same('a', value)
      same(sample(3), value)
    }
    const thrown = outcome(() => crc32('a', -1)) as { threw: unknown[] }
    expect(thrown.threw).toEqual([true, 'RangeError', 'ERR_OUT_OF_RANGE', 'The value of "value" is out of range. It must be >= 0 && <= 4294967295. Received -1'])
  })

  it('checks the data before the value', () => {
    same(5, 'x')
    same({}, -1)
    same(undefined, null)
  })
})

describe('zlib.crc32 as a member of the module', () => {
  it('is one function on the default export and the namespace, with Node\'s name and length', () => {
    expect(shim.crc32).toBe(crc32)
    expect([crc32.name, crc32.length]).toEqual([nodeZlib.crc32.name, nodeZlib.crc32.length])
    expect(Object.getOwnPropertyDescriptor(shim, 'crc32')).toEqual({ ...Object.getOwnPropertyDescriptor(nodeZlib, 'crc32'), value: crc32 })
  })

  it('works taken off the module and called with another `this`', () => {
    const { crc32: taken } = shim
    expect(taken.call(null, 'a')).toBe(nodeZlib.crc32('a'))
    expect(taken('a')).toBe(crc32('a'))
  })
})
