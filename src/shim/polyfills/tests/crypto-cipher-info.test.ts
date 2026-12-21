// `crypto.getCipherInfo` (polyfills/crypto-cipher-info.ts): for each cipher name `createCipheriv` takes, and each number
// of such a cipher, Node's answer, and Node's checks of the arguments and of the `keyLength` and `ivLength` options. A
// cipher the page does not have is `undefined`, where Node answers.

import { getCipherInfo as nodeGetCipherInfo } from 'node:crypto'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import crypto, { getCipherInfo } from '../crypto.js'
import { outcomeOf } from './support/crypto-outcome.js'

type Info = (...args: unknown[]) => unknown
const shimInfo = getCipherInfo as unknown as Info
const realInfo = nodeGetCipherInfo as unknown as Info

// The names the page's createCipheriv takes: browserify-cipher's own list, which a page build gets from its browser entry.
const taken = createRequire(import.meta.url)('browserify-cipher/browser') as { getCiphers: () => string[] }
const NAMES = taken.getCiphers()

describe('crypto.getCipherInfo', () => {
  it('answers for every cipher the page has as Node does, by name in any case and by number', () => {
    expect(NAMES).toHaveLength(35)
    for (const name of NAMES) {
      const real = realInfo(name) as { nid: number }
      expect(real, name).toBeDefined()
      for (const asked of [name, name.toUpperCase(), name.replace(/^./, (first) => first.toUpperCase())]) {
        expect(outcomeOf(() => shimInfo(asked)), asked).toEqual(outcomeOf(() => realInfo(asked)))
      }
      expect(outcomeOf(() => shimInfo(real.nid)), `${name} by number`).toEqual(outcomeOf(() => realInfo(real.nid)))
    }
  })

  it('is undefined for a name or number the page has no cipher for, where Node knows ciphers', () => {
    for (const name of ['aes-128-xts', 'chacha20-poly1305', 'aes-128-ccm', 'camellia-128-cbc', 'id-aes128-gcm', 'nope', '', '419', 'des-ede3-ecb']) {
      expect(shimInfo(name), name).toBeUndefined()
    }
    for (const nid of [0, 1, -1, 9999999, 1019, 913, 958]) expect(shimInfo(nid), String(nid)).toBeUndefined()
    expect(realInfo('chacha20-poly1305')).toBeDefined()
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
    expect(getCipherInfo.length).toBe(nodeGetCipherInfo.length)
    expect(crypto.getCipherInfo).toBe(getCipherInfo)
  })

  it('leaves the key order of the answer as Node\'s and a mode with no vector without ivLength', () => {
    expect(Object.keys(shimInfo('aes-128-cbc') as object)).toEqual(Object.keys(realInfo('aes-128-cbc') as object))
    expect(Object.keys(shimInfo('aes-128-ecb') as object)).toEqual(Object.keys(realInfo('aes-128-ecb') as object))
    expect(shimInfo('aes-128-ecb')).not.toHaveProperty('ivLength')
    expect(shimInfo('aes-128-gcm', { ivLength: 0 })).not.toHaveProperty('ivLength')
  })
})
