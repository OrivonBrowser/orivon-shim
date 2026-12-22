// `crypto.getCipherInfo` (polyfills/crypto-cipher-info.ts): for every cipher name and number Node knows, Node's answer,
// and Node's checks of the arguments and of the `keyLength` and `ivLength` options.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import crypto, { getCipherInfo } from '../crypto.js'
import { outcomeOf } from './support/crypto-outcome.js'
import { ABSENT_HERE } from './support/absent-ciphers.js'

type Info = (...args: unknown[]) => unknown
const shimInfo = getCipherInfo as unknown as Info
const realInfo = nodeCrypto.getCipherInfo as unknown as Info

// The names createCipheriv takes, and the ciphers OpenSSL knows and Node does not set up.
const LISTED = (crypto as unknown as { getCiphers: () => string[] }).getCiphers()
const SERVED = LISTED.filter((name) => !ABSENT_HERE.includes(name))
const LEGACY = ['des', 'des-cbc', 'des-ecb', 'desx-cbc', 'bf', 'bf-cbc', 'cast5-cbc', 'rc2-cbc', 'rc4', 'rc4-40', 'idea-cbc', 'seed-cbc', 'rc4-hmac-md5']
const OTHER_NAMES = ['2.16.840.1.101.3.4.1.2', '2.16.840.1.101.3.4.1.6', '1.3.14.3.2.7', 'blowfish', 'cast', 'des-ede-ecb']
const NAMES = [...SERVED, ...LEGACY, ...OTHER_NAMES]

describe('crypto.getCipherInfo', () => {
  it('answers for every cipher the page has as Node does, by name in any case and by number', () => {
    expect(SERVED).toEqual(nodeCrypto.getCiphers())
    for (const name of NAMES) {
      const real = realInfo(name) as { nid: number }
      expect(real, name).toBeDefined()
      for (const asked of [name, name.toUpperCase(), name.replace(/^./, (first) => first.toUpperCase())]) {
        expect(outcomeOf(() => shimInfo(asked)), asked).toEqual(outcomeOf(() => realInfo(asked)))
      }
      expect(outcomeOf(() => shimInfo(real.nid)), `${name} by number`).toEqual(outcomeOf(() => realInfo(real.nid)))
    }
  })

  it('answers for every number as Node does, and is undefined for a name or number Node has no cipher for', () => {
    const absent = new Set(ABSENT_HERE.map((name) => (shimInfo(name) as { nid: number }).nid))
    for (let nid = -1; nid < 2000; nid++) if (!absent.has(nid)) expect(outcomeOf(() => shimInfo(nid)), String(nid)).toEqual(outcomeOf(() => realInfo(nid)))
    for (const name of ['nope', '', '419', 'aes-128-cbc-cts', 'aes-128-siv', 'camellia-128-gcm', 'sha256']) {
      expect(shimInfo(name), name).toBeUndefined()
      expect(realInfo(name), name).toBeUndefined()
    }
    expect(shimInfo(9999999)).toBeUndefined()
  })

  it('gives Node\'s answer for the keyLength and ivLength options, a vector of any length for GCM, and refuses a size the cipher does not take', () => {
    const sizes = [undefined, -1, 0, 1, 7, 8, 11, 12, 13, 16, 17, 24, 32, 64, 2 ** 20, 2 ** 31 - 1]
    for (const name of NAMES) {
      for (const keyLength of sizes) {
        for (const ivLength of sizes) {
          const options = { keyLength, ivLength }
          expect(outcomeOf(() => shimInfo(name, options)), `${name} ${JSON.stringify(options)}`).toEqual(outcomeOf(() => realInfo(name, options)))
        }
      }
    }
  })

  it('checks its arguments in Node\'s order and with Node\'s errors', () => {
    const names: unknown[] = [undefined, null, {}, true, 419n, 1.5, NaN, Infinity, 2 ** 31, -(2 ** 31) - 1, 2 ** 40, 'aes-128-cbc', 419, 'nope']
    const options: unknown[] = [undefined, null, 5, 'x', [], () => {}, {}, { keyLength: '16' }, { ivLength: '16' }, { keyLength: 1.5 }, { ivLength: 1.5 }, { keyLength: null },
      { ivLength: null }, { keyLength: undefined }, { keyLength: 2 ** 32 }, { ivLength: 2 ** 31 }, { ivLength: -(2 ** 31) - 1 }, { keyLength: NaN }, { keyLength: Infinity }, { keyLength: 16, ivLength: 'x' },
      { keyLength: 'x', ivLength: 'y' }]
    for (const name of names) {
      for (const option of options) {
        // A bigint is shown with its n in Node's message and without it in the shared helper's: compare the code and the kind of error.
        const shim = outcomeOf(() => shimInfo(name, option))
        const real = outcomeOf(() => realInfo(name, option))
        if (typeof name === 'bigint') {
          expect({ ...shim.threw, message: '' }, `${String(name)}, ${JSON.stringify(option)}`).toEqual({ ...real.threw, message: '' })
        } else {
          expect(shim, `${String(name)}, ${JSON.stringify(option)}`).toEqual(real)
        }
      }
    }
  })

  it('has Node\'s length and is the same function by name and by default export', () => {
    expect(getCipherInfo.length).toBe(nodeCrypto.getCipherInfo.length)
    expect(crypto.getCipherInfo).toBe(getCipherInfo)
  })

  it('leaves the key order of the answer as Node\'s and a mode with no vector without ivLength', () => {
    expect(Object.keys(shimInfo('aes-128-cbc') as object)).toEqual(Object.keys(realInfo('aes-128-cbc') as object))
    expect(Object.keys(shimInfo('aes-128-ecb') as object)).toEqual(Object.keys(realInfo('aes-128-ecb') as object))
    expect(shimInfo('aes-128-ecb')).not.toHaveProperty('ivLength')
    expect(shimInfo('aes-128-gcm', { ivLength: 0 })).not.toHaveProperty('ivLength')
  })
})
