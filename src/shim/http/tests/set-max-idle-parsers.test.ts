// http.setMaxIdleHTTPParsers: the shim keeps no pool of parsers, so the call only checks its argument, and checks it
// as Node does. Each case runs Node's own function on the same value and compares what it throws, message and all.

import nodeHttp from 'node:http'
import { describe, expect, it } from 'vitest'
import { setMaxIdleHTTPParsers } from '../http.js'

function outcome (call: (max: never) => unknown, value: unknown): string {
  try {
    return `returned ${String(call(value as never))}`
  } catch (error) {
    const thrown = error as Error & { code?: string }
    return `${thrown.constructor.name} ${thrown.code ?? ''} ${thrown.message}`
  }
}

describe('http.setMaxIdleHTTPParsers', () => {
  it.each<[string, unknown]>([
    ['1', 1], ['5', 5], ['the largest safe integer', Number.MAX_SAFE_INTEGER],
    ['0', 0], ['-1', -1], ['1.5', 1.5], ['NaN', Number.NaN], ['Infinity', Number.POSITIVE_INFINITY], ['-Infinity', Number.NEGATIVE_INFINITY],
    ['2^53', 2 ** 53], ['2^60', 2 ** 60],
    ['a numeric string', '1'], ['undefined', undefined], ['null', null], ['an object', {}], ['an array', [1]], ['a function', () => {}], ['a boolean', true]
  ])('answers %s as Node does', (_name, value) => {
    const expected = outcome(nodeHttp.setMaxIdleHTTPParsers as (max: never) => unknown, value)
    expect(outcome(setMaxIdleHTTPParsers, value)).toBe(expected)
  })

  it('returns undefined for a size it accepts, and has no effect to read back', () => {
    expect(setMaxIdleHTTPParsers(8)).toBeUndefined()
  })
})
