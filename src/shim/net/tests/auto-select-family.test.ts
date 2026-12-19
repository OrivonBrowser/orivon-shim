// The four defaults of net's address-family auto-selection, answered beside Node's own: what each call returns and
// the error it throws for a value Node refuses, word for word.

import { getDefaultAutoSelectFamily as realGet, getDefaultAutoSelectFamilyAttemptTimeout as realGetTimeout, setDefaultAutoSelectFamily as realSet, setDefaultAutoSelectFamilyAttemptTimeout as realSetTimeout } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import {
  getDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout,
  setDefaultAutoSelectFamily, setDefaultAutoSelectFamilyAttemptTimeout
} from '../auto-select-family.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

/** What a call did: its answer, or the error's class, code and text. */
function outcome (call: () => unknown): unknown {
  try {
    return { returned: call() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { threw: { name, code, message } }
  }
}

afterEach(() => {
  setDefaultAutoSelectFamily(true)
  setDefaultAutoSelectFamilyAttemptTimeout(250)
  realSet(true)
  realSetTimeout(250)
})

describe('net.setDefaultAutoSelectFamily and getDefaultAutoSelectFamily', () => {
  it('starts as Node does, on, and answers back what was set', () => {
    expect(getDefaultAutoSelectFamily()).toBe(realGet())
    expect(getDefaultAutoSelectFamily()).toBe(true)
    expect(setDefaultAutoSelectFamily(false)).toBeUndefined()
    expect(getDefaultAutoSelectFamily()).toBe(false)
    setDefaultAutoSelectFamily(true)
    expect(getDefaultAutoSelectFamily()).toBe(true)
  })

  it('refuses everything but a boolean with the error Node throws, and keeps the value it had', () => {
    for (const value of [undefined, null, 0, 1, 'true', {}, [], () => {}, Symbol.for('x'), 10n]) {
      expect(outcome(() => setDefaultAutoSelectFamily(value))).toEqual(outcome(() => realSet(value as boolean)))
      expect(getDefaultAutoSelectFamily()).toBe(true)
    }
    expect(outcome(() => setDefaultAutoSelectFamily('true'))).toEqual({
      threw: { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "value" argument must be of type boolean. Received type string (\'true\')' }
    })
  })
})

describe('net.setDefaultAutoSelectFamilyAttemptTimeout and getDefaultAutoSelectFamilyAttemptTimeout', () => {
  it('starts at 250 ms as Node does, and answers back what was set', () => {
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(realGetTimeout())
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(250)
    expect(setDefaultAutoSelectFamilyAttemptTimeout(1000)).toBeUndefined()
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(1000)
    setDefaultAutoSelectFamilyAttemptTimeout(2 ** 31 - 1)
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(2 ** 31 - 1)
  })

  it('raises a value under 10 to 10, the floor Node keeps', () => {
    for (const value of [1, 9, 10]) {
      setDefaultAutoSelectFamilyAttemptTimeout(value)
      realSetTimeout(value)
      expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(10)
      expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(realGetTimeout())
    }
    setDefaultAutoSelectFamilyAttemptTimeout(11)
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(11)
  })

  it('refuses what Node refuses, with its words: a type, an integer, and 1 to 2147483647', () => {
    const values = [undefined, null, 0, -1, 250.5, NaN, Infinity, -Infinity, '10', {}, true, 10n, 2 ** 31, 2 ** 32, 2 ** 32 + 1, 1e10, 1e21]
    for (const value of values) {
      expect(outcome(() => setDefaultAutoSelectFamilyAttemptTimeout(value))).toEqual(outcome(() => realSetTimeout(value as number)))
      expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(250)
    }
    expect(outcome(() => setDefaultAutoSelectFamilyAttemptTimeout(0))).toEqual({
      threw: { name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: 'The value of "value" is out of range. It must be >= 1 && <= 2147483647. Received 0' }
    })
    expect(outcome(() => setDefaultAutoSelectFamilyAttemptTimeout(250.5))).toEqual({
      threw: { name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: 'The value of "value" is out of range. It must be an integer. Received 250.5' }
    })
  })
})

describe('the module net', () => {
  it('has the four functions, on the default export too, and they are the ones above', async () => {
    ;(globalThis as GlobalWithOrivon).orivon = {} as unknown as Orivon
    try {
      const net = await import('../net.js')
      for (const name of ['getDefaultAutoSelectFamily', 'setDefaultAutoSelectFamily', 'getDefaultAutoSelectFamilyAttemptTimeout', 'setDefaultAutoSelectFamilyAttemptTimeout'] as const) {
        expect(typeof net[name]).toBe('function')
        expect(net.default[name]).toBe(net[name])
      }
      net.setDefaultAutoSelectFamilyAttemptTimeout(300)
      expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(300)
      expect(net.default.getDefaultAutoSelectFamily()).toBe(true)
    } finally {
      delete (globalThis as GlobalWithOrivon).orivon
    }
  })

  it('keeps the call shape of Node: one parameter to set, none to get', () => {
    expect([getDefaultAutoSelectFamily.length, getDefaultAutoSelectFamilyAttemptTimeout.length]).toEqual([realGet.length, realGetTimeout.length])
    expect([setDefaultAutoSelectFamily.length, setDefaultAutoSelectFamilyAttemptTimeout.length]).toEqual([realSet.length, realSetTimeout.length])
  })
})
