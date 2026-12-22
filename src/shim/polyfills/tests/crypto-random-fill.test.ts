// `crypto.randomFill` and `randomFillSync` of the page, held to Node's own: every view and `ArrayBuffer`, `offset` and
// `size` in elements, the bytes outside them untouched, and Node's class, code and message for what it refuses.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'

type Api = typeof nodeCrypto
const shim = page as unknown as Api

const TARGETS: Array<[string, () => ArrayBufferView | ArrayBuffer]> = [
  ['Uint8Array', () => new Uint8Array(64)], ['Uint16Array', () => new Uint16Array(32)], ['Uint32Array', () => new Uint32Array(16)],
  ['Float64Array', () => new Float64Array(8)], ['BigInt64Array', () => new BigInt64Array(8)], ['DataView', () => new DataView(new ArrayBuffer(64))],
  ['ArrayBuffer', () => new ArrayBuffer(64)], ['SharedArrayBuffer', () => new SharedArrayBuffer(64) as unknown as ArrayBuffer],
  ['a view inside a buffer', () => new Uint32Array(new ArrayBuffer(128), 32, 16)]
]
const bytesOf = (target: ArrayBufferView | ArrayBuffer): Uint8Array =>
  ArrayBuffer.isView(target) ? new Uint8Array(target.buffer, target.byteOffset, target.byteLength) : new Uint8Array(target)

describe('what is filled', () => {
  it.each(TARGETS)('%s: all of it, and only the elements asked for', (_name, make) => {
    const whole = make()
    expect(shim.randomFillSync(whole as Uint8Array)).toBe(whole)
    expect(bytesOf(whole).filter((byte) => byte === 0).length).toBeLessThan(16)

    const part = make()
    const element = (part as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1
    shim.randomFillSync(part as Uint8Array, 2, 4)
    const bytes = bytesOf(part)
    expect(bytes.subarray(0, 2 * element).every((byte) => byte === 0)).toBe(true)
    expect(bytes.subarray(6 * element).every((byte) => byte === 0)).toBe(true)
    expect(bytes.subarray(2 * element, 6 * element).some((byte) => byte !== 0)).toBe(true)
  })

  it('fills past the 65536 bytes getRandomValues takes at once', () => {
    const big = shim.randomFillSync(new Uint32Array(100_000))
    expect(new Uint8Array(big.buffer, 390_000).some((byte) => byte !== 0)).toBe(true)
  })

  it.each([
    ['(buf, callback)', (api: Api, buffer: Uint32Array, done: () => void) => { api.randomFill(buffer, done) }],
    ['(buf, offset, callback)', (api: Api, buffer: Uint32Array, done: () => void) => { api.randomFill(buffer, 1, done) }],
    ['(buf, offset, size, callback)', (api: Api, buffer: Uint32Array, done: () => void) => { api.randomFill(buffer, 1, 2, done) }]
  ] as const)('randomFill %s calls back after it returns', async (_name, call) => {
    const buffer = new Uint32Array(8)
    let returned = false
    await new Promise<void>((resolve) => {
      call(shim, buffer, () => { expect(returned).toBe(true); resolve() })
      returned = true
    })
    expect(buffer.some((word) => word !== 0)).toBe(true)
  })
})

describe('what is refused, as Node refuses it', () => {
  function outcome (call: () => unknown): string {
    try {
      call()
      return 'returns'
    } catch (error) {
      const { code, message, name } = error as Error & { code?: string }
      return `${name} ${String(code)} ${message}`
    }
  }
  const words = (): Uint32Array => new Uint32Array(4)
  const done = (): void => {}

  it.each([
    ['an array', (api: Api) => api.randomFillSync([1] as never)], ['a string', (api: Api) => api.randomFillSync('a' as never)],
    ['an offset past the end', (api: Api) => api.randomFillSync(words(), 5)], ['a negative offset', (api: Api) => api.randomFillSync(words(), -1)],
    ['an offset that is text', (api: Api) => api.randomFillSync(words(), '1' as never)], ['an offset that is NaN', (api: Api) => api.randomFillSync(words(), Number.NaN)],
    ['a size past the end', (api: Api) => api.randomFillSync(words(), 1, 4)], ['a size that is text', (api: Api) => api.randomFillSync(words(), 1, 'x' as never)],
    ['a size too large', (api: Api) => api.randomFillSync(words(), 0, 2 ** 31)], ['no callback', (api: Api) => { api.randomFill(words(), undefined as never) }],
    ['a size and no callback', (api: Api) => { api.randomFill(words(), 1, 5 as never, undefined as never) }],
    ['a callback form past the end', (api: Api) => { api.randomFill(words(), 5, done) }]
  ] as const)('%s', (_name, run) => {
    expect(outcome(() => run(shim))).toBe(outcome(() => run(nodeCrypto)))
  })
})
