// StringDecoder is hand-written over TextDecoder, so it holds no decoding state in the fields Node's has: `lastChar`,
// `lastNeed` and `lastTotal` read `undefined` here, and `encoding` is the only field it carries. The byte order mark
// and the `ucs2` name the row also names are held in src/shim/tests/support-claims.test.ts. An unknown name is refused
// as Node refuses it, which `Readable#setEncoding` and the `encoding` option of the page's stream rely on.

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

  it('refuses an unknown encoding name as Node does: a TypeError, ERR_UNKNOWN_ENCODING', () => {
    const refusal = (make: () => unknown): unknown => { try { make(); return 'no throw' } catch (error) { return { name: (error as Error).name, code: (error as { code?: string }).code, message: (error as Error).message } } }
    const real = refusal(() => new NodeStringDecoder('bogus' as BufferEncoding))
    expect(real).toEqual({ name: 'TypeError', code: 'ERR_UNKNOWN_ENCODING', message: 'Unknown encoding: bogus' })
    expect(refusal(() => new StringDecoder('bogus'))).toEqual(real)
    expect(new StringDecoder('base64url').encoding).toBe('base64url')
  })
})
