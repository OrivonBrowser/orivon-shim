// `crypto.getFips`, `setFips`, `setEngine` and `secureHeapUsed` (polyfills/crypto-openssl.ts): the answers of a Node
// started with no FIPS provider, no engine and no secure heap, which is what a page is, and the one call such a Node would
// accept that a page refuses. Node's own `setFips(true)` is never called here: it would leave this process unable to hash.

import { getFips as nodeGetFips, secureHeapUsed as nodeSecureHeapUsed, setEngine as nodeSetEngine, setFips as nodeSetFips } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import crypto, { getFips, secureHeapUsed, setEngine, setFips } from '../crypto.js'
import { OrivonShimError } from '../../errors.js'
import { outcomeOf } from './support/crypto-outcome.js'

type Call = (...args: unknown[]) => unknown

describe('crypto.getFips', () => {
  it('is 0, as in a Node that has no FIPS provider on, whatever it is handed', () => {
    expect(getFips()).toBe(0)
    expect(outcomeOf(() => getFips())).toEqual(outcomeOf(() => nodeGetFips()))
    expect((getFips as Call)(1)).toBe(0)
    expect(getFips.length).toBe(nodeGetFips.length)
  })
})

describe('crypto.setFips', () => {
  it('does nothing when asked for FIPS to stay off, as Node does when it is off', () => {
    for (const off of [false, 0, null, undefined, '', NaN]) {
      expect(outcomeOf(() => (setFips as Call)(off)), String(off)).toEqual({ returned: '(undefined)' })
    }
    expect(outcomeOf(() => (setFips as Call)())).toEqual({ returned: '(undefined)' })
    expect(getFips()).toBe(0)
  })

  it('refuses to turn FIPS on, by name, and getFips stays 0: a page has no validated module to put in FIPS mode', () => {
    for (const on of [true, 1, 'x', {}]) {
      expect(() => (setFips as Call)(on), String(on)).toThrow(OrivonShimError)
      expect(() => (setFips as Call)(on), String(on)).toThrow('cannot turn FIPS mode on')
    }
    expect(getFips()).toBe(0)
    expect(setFips.length).toBe(nodeSetFips.length)
  })
})

describe('crypto.setEngine', () => {
  it('fails as Node does for an engine it has not got, and checks its arguments as Node does', () => {
    // Not 'dynamic', 'rdrand' or 'padlock': engines OpenSSL has built in, which Node accepts and a page has none of.
    const ids: unknown[] = [undefined, null, 5, {}, [], 'foo', '', '/nonexistent/foo.so', 'DYNAMIC', 'openssl']
    const flags: unknown[] = [undefined, null, 0, 1, 0xFFFF, -1, 1.5, 2 ** 32, NaN, '', 'x', true, false, {}, [], 3n]
    for (const id of ids) {
      for (const flag of flags) {
        const shim = outcomeOf(() => (setEngine as Call)(id, flag))
        const real = outcomeOf(() => (nodeSetEngine as Call)(id, flag))
        // A bigint is shown with its n in Node's message and without it in the shared helper's.
        if (typeof flag === 'bigint') expect({ ...shim.threw, message: '' }, `${String(id)} ${String(flag)}`).toEqual({ ...real.threw, message: '' })
        else expect(shim, `${String(id)} ${String(flag)}`).toEqual(real)
      }
    }
    expect(setEngine.length).toBe(nodeSetEngine.length)
  })
})

describe('crypto.secureHeapUsed', () => {
  it('is Node\'s object for a process with no secure heap, a new one each time', () => {
    expect(outcomeOf(() => secureHeapUsed())).toEqual(outcomeOf(() => nodeSecureHeapUsed()))
    expect(Object.keys(secureHeapUsed())).toEqual(Object.keys(nodeSecureHeapUsed() as object))
    expect(secureHeapUsed()).not.toBe(secureHeapUsed())
    expect(secureHeapUsed.length).toBe(nodeSecureHeapUsed.length)
  })

  it('is the same function by name and by default export, for every member of the file', () => {
    expect(crypto.getFips).toBe(getFips)
    expect(crypto.setFips).toBe(setFips)
    expect(crypto.setEngine).toBe(setEngine)
    expect(crypto.secureHeapUsed).toBe(secureHeapUsed)
  })
})
