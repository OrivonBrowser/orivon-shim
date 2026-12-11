// StringDecoder is hand-written over TextDecoder, so it holds no decoding state in the fields Node's has: `lastChar`,
// `lastNeed` and `lastTotal` read `undefined` here, and `encoding` is the only field it carries. The byte order mark
// and the `ucs2` name the row also names are held in src/shim/tests/support-claims.test.ts.

import { StringDecoder as NodeStringDecoder } from 'node:string_decoder'
import { describe, expect, it } from 'vitest'
import { StringDecoder } from '../string-decoder.js'

describe('StringDecoder', () => {
  it('reads lastChar, lastNeed and lastTotal as undefined, where Node holds a pending character in them', () => {
    const shim = new StringDecoder('utf8') as unknown as Record<string, unknown>
    const real = new NodeStringDecoder('utf8') as unknown as Record<string, unknown>
    // Half of a three-byte character: Node now needs two more bytes of it.
    ;(shim as unknown as { write: (chunk: Uint8Array) => string }).write(Uint8Array.of(0xE2))
    ;(real as unknown as { write: (chunk: Uint8Array) => string }).write(Uint8Array.of(0xE2))
    expect([real.lastNeed, real.lastTotal]).toEqual([2, 3])
    expect(real.lastChar).toBeInstanceOf(Uint8Array)
    expect([shim.lastChar, shim.lastNeed, shim.lastTotal]).toEqual([undefined, undefined, undefined])
  })

  it('still holds the character across chunks, in state Node\'s fields do not show', () => {
    const decoder = new StringDecoder('utf8')
    expect(decoder.write(Uint8Array.of(0xE2, 0x82))).toBe('')
    expect(decoder.write(Uint8Array.of(0xAC))).toBe('\u20ac')
    expect(Object.getOwnPropertyNames(decoder)).toEqual(['encoding'])
  })
})
