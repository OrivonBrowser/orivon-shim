// objectIdOf(): an arc of any length exact, at a cost that grows with its length.

import { describe, expect, it } from 'vitest'
import { OBJECT_ID, objectIdOf } from '../crypto-asn1.js'
import { costRatio } from './support/growth.js'

/** `1.2.` then one arc of `bytes` bytes of seven bits each, all set but the top of the last. */
const oid = (bytes: number): { tag: number, content: Uint8Array } => {
  const content = new Uint8Array(bytes + 1).fill(0xff)
  content[0] = 0x2a
  content[bytes] = 0x7f
  return { tag: OBJECT_ID, content }
}
const read = (node: ReturnType<typeof oid>) => objectIdOf(node as Parameters<typeof objectIdOf>[0])

describe('objectIdOf', () => {
  it.each([6, 7, 8, 20, 300])('reads an arc of %i bytes exactly', (bytes) => {
    expect(read(oid(bytes))).toBe(`1.2.${(1n << BigInt(7 * bytes)) - 1n}`)
  })

  it('reads an ordinary identifier', () => {
    expect(objectIdOf({ tag: OBJECT_ID, content: Uint8Array.of(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b) } as never)).toBe('1.2.840.113549.1.1.11')
  })

  it('is read in time that grows with the length of an arc', () => {
    const small = oid(4_000)
    const large = oid(32_000)
    // Eight times the bytes; a reader that shifts a byte in at a time costs 64.
    expect(costRatio(() => read(small), () => read(large))).toBeLessThan(32)
  })
})
