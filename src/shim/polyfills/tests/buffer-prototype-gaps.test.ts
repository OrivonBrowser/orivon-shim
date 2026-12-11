// `Buffer` is the buffer package's, which lacks members Node 24 has: the unsigned BigInt accessors spelled `Uint`
// (`readBigUInt64LE` exists, `readBigUint64LE` does not), the `<encoding>Slice` and `<encoding>Write` methods,
// `Buffer.copyBytesFrom`, and the `base64url` encoding. Each read is the shim's `Buffer` beside Node's.

import { describe, expect, it } from 'vitest'
import { Buffer as ShimBuffer } from '../buffer.js'

const BIGINT_SPELLINGS = ['readBigUint64LE', 'readBigUint64BE', 'writeBigUint64LE', 'writeBigUint64BE']
const SLICES = ['asciiSlice', 'base64Slice', 'base64urlSlice', 'latin1Slice', 'hexSlice', 'ucs2Slice', 'utf8Slice']
const WRITES = ['asciiWrite', 'base64Write', 'base64urlWrite', 'latin1Write', 'hexWrite', 'ucs2Write', 'utf8Write']

const member = (target: object, name: string): unknown => (target as Record<string, unknown>)[name]

describe('the Buffer prototype', () => {
  it('lacks the Uint spelling of the BigInt accessors, though the UInt spelling is there', () => {
    const buffer = ShimBuffer.alloc(8)
    for (const name of BIGINT_SPELLINGS) {
      expect(typeof member(Buffer.prototype, name), `Node: ${name}`).toBe('function')
      expect(member(buffer, name), `shim: ${name}`).toBeUndefined()
    }
    expect(typeof member(buffer, 'readBigUInt64LE')).toBe('function')
    expect(typeof member(buffer, 'writeBigUInt64BE')).toBe('function')
  })

  it('lacks the <encoding>Slice and <encoding>Write methods', () => {
    const buffer = ShimBuffer.from('ab')
    for (const name of [...SLICES, ...WRITES]) {
      expect(typeof member(Buffer.prototype, name), `Node: ${name}`).toBe('function')
      expect(member(buffer, name), `shim: ${name}`).toBeUndefined()
    }
  })

  it('answers the same through toString and write, which is the way a program without them goes', () => {
    const buffer = ShimBuffer.from('ab')
    expect(buffer.toString('hex')).toBe(Buffer.from('ab').toString('hex'))
    expect(buffer.write('c', 1)).toBe(1)
    expect(buffer.toString('latin1')).toBe('ac')
  })

  it('has every other method Node\'s has', () => {
    const names = (target: object): string[] => {
      const found = new Set<string>()
      for (let proto: object | null = target; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
        for (const name of Object.getOwnPropertyNames(proto)) found.add(name)
      }
      return [...found]
    }
    const have = names(ShimBuffer.prototype)
    expect(names(Buffer.prototype).filter((name) => !have.includes(name)).sort()).toEqual([...BIGINT_SPELLINGS, ...SLICES, ...WRITES].sort())
  })
})

describe('the Buffer class', () => {
  it('has no copyBytesFrom', () => {
    expect(typeof member(Buffer, 'copyBytesFrom')).toBe('function')
    expect(member(ShimBuffer, 'copyBytesFrom')).toBeUndefined()
  })

  it('refuses the base64url encoding by name, where Node reads and writes it', () => {
    expect(() => ShimBuffer.from('YQ', 'base64url' as never)).toThrow()
    expect(() => ShimBuffer.from('a').toString('base64url' as never)).toThrow(/Unknown encoding/)
    expect(Buffer.from('a').toString('base64url')).toBe('YQ')
    expect(Buffer.from('YQ', 'base64url').toString()).toBe('a')
  })

  it('has every static Node\'s has, but copyBytesFrom', () => {
    const missing = Object.getOwnPropertyNames(Buffer).filter((name) => !(name in ShimBuffer))
    expect(missing).toEqual(['copyBytesFrom'])
  })
})
