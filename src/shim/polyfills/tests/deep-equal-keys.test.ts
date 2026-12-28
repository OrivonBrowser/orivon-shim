// Two keys are equal only where Node says so: `equals()` for a `KeyObject`; type, extractable flag, algorithm, usages
// and material for a `CryptoKey`.

import { webcrypto as nodeWebcrypto } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createPrivateKey, createPublicKey, createSecretKey, generateKeyPairSync, webcrypto } from '../crypto.js'
import { isDeepEqual } from '../deep-equal.js'

const secret = (fill: number): unknown => createSecretKey(new Uint8Array(32).fill(fill))

describe('isDeepEqual of keys', () => {
  it('compares two KeyObjects by their material', () => {
    expect(isDeepEqual(secret(1), secret(1), true)).toBe(true)
    expect(isDeepEqual(secret(1), secret(2), true)).toBe(false)
    expect(isDeepEqual(secret(1), secret(2), false)).toBe(false)
    expect(isDeepEqual({ key: secret(1) }, { key: secret(2) }, true)).toBe(false)
    type Pair = { publicKey: { export: (options: object) => string }, privateKey: { export: (options: object) => string } }
    const first = generateKeyPairSync('ed25519') as unknown as Pair
    const second = generateKeyPairSync('ed25519') as unknown as Pair
    const again = createPublicKey(first.publicKey.export({ type: 'spki', format: 'pem' }))
    expect(isDeepEqual(first.publicKey, again, true)).toBe(true)
    expect(isDeepEqual(first.publicKey, second.publicKey, true)).toBe(false)
    expect(isDeepEqual(first.privateKey, createPrivateKey(second.privateKey.export({ type: 'pkcs8', format: 'pem' })), true)).toBe(false)
  })

  it('compares two CryptoKeys of the shim\'s subtle by their material, usages, algorithm and extractable flag', async () => {
    const key = async (fill: number, extractable = false, usages: KeyUsage[] = ['encrypt']): Promise<unknown> =>
      await webcrypto.subtle.importKey('raw', new Uint8Array(16).fill(fill), 'AES-GCM', extractable, usages)
    expect(isDeepEqual(await key(1), await key(1), true)).toBe(true)
    expect(isDeepEqual(await key(1), await key(2), true)).toBe(false)
    expect(isDeepEqual(await key(1), await key(1, true), true)).toBe(false)
    expect(isDeepEqual(await key(1), await key(1, false, ['decrypt']), true)).toBe(false)
  })

  it('calls two different CryptoKeys of the page\'s own subtle unequal, and one equal to itself', async () => {
    const generate = async (): Promise<unknown> => await nodeWebcrypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, false, ['encrypt'])
    const [first, second] = [await generate(), await generate()]
    expect(isDeepEqual(first, second, true)).toBe(false)
    expect(isDeepEqual(first, first, true)).toBe(true)
    expect(isDeepEqual(first, {}, true)).toBe(false)
  })
})
