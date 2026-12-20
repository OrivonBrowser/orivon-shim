// The members of Node 24's Buffer that the `buffer` package lacks, and the shim now has: the unsigned BigInt accessors
// spelled `Uint`, the `<encoding>Slice` and `<encoding>Write` methods, `Buffer.copyBytesFrom`, and the `base64url`
// encoding. Each read is the shim's `Buffer` beside Node's.

import { describe, expect, it } from 'vitest'
import { Buffer as PackageTypedBuffer } from '../buffer.js'

/** The shim's class, typed as Node types its own: the package's typings leave out what this file is about. */
const ShimBuffer = PackageTypedBuffer as unknown as typeof Buffer

const BIGINT_SPELLINGS = ['readBigUint64LE', 'readBigUint64BE', 'writeBigUint64LE', 'writeBigUint64BE']
const ENCODINGS = ['ascii', 'base64', 'base64url', 'latin1', 'hex', 'ucs2', 'utf8']
const SLICES = ENCODINGS.map((name) => `${name}Slice`)
const WRITES = ENCODINGS.map((name) => `${name}Write`)

const member = (target: object, name: string): unknown => (target as Record<string, unknown>)[name]

function names (target: object): string[] {
  const found = new Set<string>()
  for (let proto: object | null = target; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
    for (const name of Object.getOwnPropertyNames(proto)) found.add(name)
  }
  return [...found]
}

describe('the Buffer prototype', () => {
  it('has the Uint spelling of the BigInt accessors, the same function as the UInt spelling', () => {
    const buffer = ShimBuffer.alloc(8)
    for (const name of BIGINT_SPELLINGS) {
      expect(typeof member(Buffer.prototype, name), `Node: ${name}`).toBe('function')
      expect(typeof member(buffer, name), `shim: ${name}`).toBe('function')
      expect(member(buffer, name), `shim: ${name}`).toBe(member(buffer, name.replace('Uint', 'UInt')))
    }
    expect(buffer.writeBigUint64BE(0x0102030405060708n)).toBe(8)
    expect(buffer.readBigUint64BE()).toBe(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]).readBigUint64BE())
  })

  it('has the <encoding>Slice and <encoding>Write methods, and they read and write what Node\'s do', () => {
    const bytes = [0x68, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xff, 0x00, 0x41]
    for (const name of [...SLICES, ...WRITES]) {
      expect(typeof member(Buffer.prototype, name), `Node: ${name}`).toBe('function')
      expect(typeof member(ShimBuffer.prototype, name), `shim: ${name}`).toBe('function')
    }
    for (const name of SLICES) {
      const slice = (buffer: object): string => (member(buffer, name) as (start: number, end: number) => string).call(buffer, 1, 8)
      expect(slice(ShimBuffer.from(bytes)), name).toBe(slice(Buffer.from(bytes)))
    }
    for (const name of WRITES) {
      const node = Buffer.alloc(8, 0x7a)
      const shim = ShimBuffer.alloc(8, 0x7a)
      const write = (buffer: object): number => (member(buffer, name) as (text: string, at: number) => number).call(buffer, 'Zm9v', 1)
      expect(write(shim), name).toBe(write(node))
      expect(shim.toString('hex'), name).toBe(node.toString('hex'))
    }
  })

  it('answers through toString and write as it does through the slice and write methods', () => {
    const buffer = ShimBuffer.from('ab')
    expect(buffer.toString('hex')).toBe(Buffer.from('ab').toString('hex'))
    expect(buffer.write('c', 1)).toBe(1)
    expect(buffer.toString('latin1')).toBe('ac')
  })

  it('has every method Node\'s has', () => {
    const have = names(ShimBuffer.prototype)
    expect(names(Buffer.prototype).filter((name) => !have.includes(name)).sort()).toEqual([])
  })
})

describe('the Buffer class', () => {
  it('has copyBytesFrom, which copies the bytes of a range of a typed array', () => {
    const view = new Uint16Array([1, 2, 3])
    expect([...ShimBuffer.copyBytesFrom(view, 1, 1)]).toEqual([2, 0])
    expect(ShimBuffer.copyBytesFrom(view).length).toBe(6)
    expect(ShimBuffer.copyBytesFrom(view, 3).length).toBe(0)
    expect(() => ShimBuffer.copyBytesFrom([1] as never)).toThrow(/The "view" argument must be an instance of TypedArray/)
  })

  it('reads and writes the base64url encoding, in every method that takes an encoding', () => {
    const bytes = Buffer.from([0xfb, 0xff, 0xfe, 0x3e])
    expect(bytes.toString('base64url')).toBe('-__-Pg')
    expect(ShimBuffer.from(bytes).toString('base64url')).toBe('-__-Pg')
    expect([...ShimBuffer.from('-__-Pg', 'base64url')]).toEqual([...bytes])
    expect([...ShimBuffer.from('+//+Pg==', 'base64url')]).toEqual([...bytes])
    expect(ShimBuffer.byteLength('-__-Pg', 'base64url')).toBe(Buffer.byteLength('-__-Pg', 'base64url'))
    expect(ShimBuffer.isEncoding('base64url')).toBe(true)
    expect([...ShimBuffer.alloc(6, '-__-', 'base64url')]).toEqual([...Buffer.alloc(6, '-__-', 'base64url')])
    const target = ShimBuffer.alloc(6)
    expect(target.write('-__-Pg', 'base64url')).toBe(4)
    expect(target.indexOf('Pg', 0, 'base64url')).toBe(Buffer.from(target).indexOf('Pg', 0, 'base64url'))
  })

  it('has every static Node\'s has', () => {
    const missing = Object.getOwnPropertyNames(Buffer).filter((name) => !(name in ShimBuffer))
    expect(missing).toEqual([])
  })
})
