// `encapsulate` with an RSA public key whose modulus is 3 or less. RSASVE draws its shared key z from 2 to n - 2, a range with
// no integer in it for such a modulus, so OpenSSL fails the operation whatever the exponent, and Node throws
// `ERR_CRYPTO_OPERATION_FAILED` 'Failed to perform encapsulation' (its callback form gives the codeless 'Deriving bits failed' of
// every job). `createPublicKey` takes the key all the same, from a JWK of one or two bytes. The page must give Node's answer at
// once: the draw of z is counted, so a call that keeps drawing fails the test at a bound instead of holding the worker, and no
// assertion stands on a clock.

import * as nodeCrypto from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { outcomeOf } from './support/crypto-outcome.js'

// A loop that never finds a z draws without end: past this many draws the page's source of random bytes throws instead.
const draws = vi.hoisted(() => ({ count: 0, limit: 2_000 }))

vi.mock('../crypto-keygen.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../crypto-keygen.js')>()
  return {
    ...actual,
    randomBytes: (size: number) => {
      if (++draws.count > draws.limit) throw new Error(`more than ${draws.limit} draws of random bytes: the call does not end`)
      return actual.randomBytes(size)
    }
  }
})

const page = await import('../crypto.js')

interface Api {
  encapsulate: (key: nodeCrypto.KeyObject, callback?: (error: Error | null, result?: { sharedKey: Buffer, ciphertext: Buffer }) => void) => { sharedKey: Buffer, ciphertext: Buffer } | undefined
  createPublicKey: (key: nodeCrypto.JsonWebKeyInput) => nodeCrypto.KeyObject
}
const shim = page as unknown as Api
const real = nodeCrypto as unknown as Api

beforeEach(() => { draws.count = 0 })

const jwkOf = (n: number[], e: number[]): nodeCrypto.JsonWebKeyInput => ({ key: { kty: 'RSA', n: Buffer.from(n).toString('base64url'), e: Buffer.from(e).toString('base64url') }, format: 'jwk' })

/** The moduli of 3 or less, as one byte and as two bytes with a leading zero, against exponents below and not below them. */
const TINY: Array<readonly [string, number[]]> = [
  ['0', [0]], ['1', [1]], ['2', [2]], ['3', [3]], ['3 in two bytes', [0, 3]], ['0 in two bytes', [0, 0]]
]
const EXPONENTS: Array<readonly [string, number[]]> = [['0', [0]], ['1', [1]], ['2', [2]], ['3', [3]], ['4', [4]], ['65537', [1, 0, 1]]]

describe('a modulus of 3 or less', () => {
  describe.each(TINY)('n = %s', (_label, n) => {
    it.each(EXPONENTS)('with e = %s, encapsulate fails as Node\'s does, after no draw', (_exponent, e) => {
      const input = jwkOf(n, e)
      const mine = outcomeOf(() => shim.encapsulate(shim.createPublicKey(input)))
      const theirs = outcomeOf(() => real.encapsulate(real.createPublicKey(input)))
      expect(theirs.threw).toMatchObject({ code: 'ERR_CRYPTO_OPERATION_FAILED', message: 'Failed to perform encapsulation' })
      expect(mine).toEqual(theirs)
      expect(draws.count).toBe(0)
    })

    it('hands the callback the failure every job hands it, after no draw', async () => {
      const input = jwkOf(n, [1])
      const told = async (api: Api): Promise<unknown> => await new Promise((resolve) => {
        const returned = api.encapsulate(api.createPublicKey(input), (error, result) => resolve({ returned, error: error === null ? null : { name: error.name, code: (error as { code?: unknown }).code, message: error.message }, result }))
      })
      expect(await told(shim)).toEqual(await told(real))
      expect(draws.count).toBe(0)
    })
  })
})

describe('the smallest moduli there is a shared key for', () => {
  const exponentiate = (z: bigint, e: bigint, n: bigint): bigint => { let result = 1n; for (let i = 0n; i < e; i++) result = (result * z) % n; return result }

  it.each(EXPONENTS.filter(([, e]) => e.length === 1))('n = 5, e = %s: a shared key of 2 or 3 and its power, as Node gives', (_exponent, e) => {
    for (const api of [shim, real]) {
      const { sharedKey, ciphertext } = api.encapsulate(api.createPublicKey(jwkOf([5], e)))!
      expect([sharedKey.length, ciphertext.length]).toEqual([1, 1])
      expect([2, 3]).toContain(sharedKey[0])
      expect(BigInt(ciphertext[0]!)).toBe(exponentiate(BigInt(sharedKey[0]!), BigInt(e[0]!), 5n))
    }
    expect(draws.count).toBeGreaterThan(0)
  })

  it('n = 4, whose only shared key is 2, is found after a few draws', () => {
    const { sharedKey, ciphertext } = shim.encapsulate(shim.createPublicKey(jwkOf([4], [3])))!
    expect(sharedKey.toString('hex')).toBe('02')
    expect(ciphertext.length).toBe(1)
    expect(draws.count).toBeGreaterThan(0)
  })
})
