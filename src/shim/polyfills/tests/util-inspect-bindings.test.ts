// `getProxyDetails` knows a revoked Proxy by the TypeError `Array.isArray` throws for it, and nothing else: a RangeError from
// a stack that is used up is not a Proxy. `Array.isArray` as util-primordials.ts holds it throws what a case says; the real
// stack end is read in the engine by the Chromium probe of the review tool (`inspect called near stack end`).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { format } from '../util-format.js'
import { getProxyDetails } from '../util-inspect-bindings.js'
import { inspect } from '../util-inspect.js'

const hooks = vi.hoisted(() => ({ throwFor: undefined as undefined | ((value: unknown) => unknown) }))

vi.mock('../util-primordials.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../util-primordials.js')>()
  return {
    ...original,
    ArrayIsArray: (value: unknown): boolean => {
      const thrown = hooks.throwFor?.(value)
      if (thrown !== undefined) throw thrown
      return original.ArrayIsArray(value)
    }
  }
})

const OVERFLOW = (): RangeError => new RangeError('Maximum call stack size exceeded')

afterEach(() => { hooks.throwFor = undefined })

describe('getProxyDetails', () => {
  it('answers null for a revoked Proxy, which Array.isArray refuses with a TypeError', () => {
    const { proxy, revoke } = Proxy.revocable({ a: 1 }, {})
    revoke()
    expect(getProxyDetails(proxy, false)).toBeNull()
    expect(inspect(proxy)).toBe('<Revoked Proxy>')
    expect(format('%s', proxy)).toBe('<Revoked Proxy>')
  })

  it('answers undefined for an object and a live Proxy', () => {
    expect(getProxyDetails({}, false)).toBeUndefined()
    expect(getProxyDetails(new Proxy({}, {}), false)).toBeUndefined()
  })

  it('lets a RangeError through, where it used to answer that the value is a revoked Proxy', () => {
    const marker = OVERFLOW()
    hooks.throwFor = () => marker
    expect(() => getProxyDetails({}, false)).toThrow(marker)
  })

  it('lets any error that is not a TypeError through', () => {
    for (const error of [new Error('x'), new RangeError('y'), 'text', { not: 'an error' }]) {
      hooks.throwFor = () => error
      let caught: unknown
      try { getProxyDetails({}, false) } catch (thrown) { caught = thrown }
      expect(caught).toBe(error)
    }
  })

  it('takes a TypeError for a revoked Proxy', () => {
    hooks.throwFor = () => new TypeError('Cannot perform \'IsArray\' on a proxy that has been revoked')
    expect(getProxyDetails({}, false)).toBeNull()
  })
})

describe('inspect and format with a stack that runs out inside the check', () => {
  it('print Node\'s interrupted marker for the value being written, not a revoked Proxy', () => {
    const inner = { b: 1 }
    hooks.throwFor = (value) => value === inner ? OVERFLOW() : undefined
    expect(inspect({ a: inner })).toBe('[Object: Inspection interrupted prematurely. Maximum call stack size exceeded.]')
  })

  it('format lets the RangeError of the check through', () => {
    const target = { value: 1 }
    hooks.throwFor = (value) => value === target ? OVERFLOW() : undefined
    expect(() => format('%s', target)).toThrow(RangeError)
  })
})
