import { describe, expect, it } from 'vitest'
import { createSecretKey } from '../crypto-key-object.js'
import { types } from '../util.js'

const isKeyObject = (types as unknown as { isKeyObject: (value: unknown) => boolean }).isKeyObject

describe('util.types.isKeyObject', () => {
  it('knows a KeyObject of this crypto, and nothing else', () => {
    expect(isKeyObject(createSecretKey(new Uint8Array(16)))).toBe(true)
    for (const value of [null, undefined, {}, 'key', new Uint8Array(16)]) expect(isKeyObject(value)).toBe(false)
  })
})
