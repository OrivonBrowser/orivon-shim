import { describe, expect, it } from 'vitest'
import reporters from '../reporters/index.js'

/** The shape of `require('node:test/reporters')` on Node 24.11.1 (support/ has the probe that printed it). */
describe('the node:test/reporters module', () => {
  it('has the five reporters in Node\'s order', () => {
    expect(Object.keys(reporters)).toEqual(['dot', 'junit', 'spec', 'tap', 'lcov'])
  })

  it('reads dot, junit and tap through getters and holds spec and lcov as values, all enumerable and configurable', () => {
    const shape = Object.fromEntries(Object.keys(reporters).map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(reporters, key) as PropertyDescriptor
      return [key, [typeof descriptor.get, typeof descriptor.value, descriptor.enumerable, descriptor.configurable, descriptor.writable]]
    }))
    expect(shape).toEqual({
      dot: ['function', 'undefined', true, true, undefined],
      junit: ['function', 'undefined', true, true, undefined],
      spec: ['undefined', 'function', true, true, false],
      tap: ['function', 'undefined', true, true, undefined],
      lcov: ['undefined', 'function', true, true, false]
    })
  })

  it('names and measures its functions as Node does', () => {
    expect(Object.fromEntries(Object.keys(reporters).map((key) => [key, (reporters as Record<string, { name: string, length: number }>)[key]?.name]))).toEqual({
      dot: 'dot', junit: 'junitReporter', spec: 'value', tap: 'tapReporter', lcov: 'value'
    })
    expect(Object.fromEntries(Object.keys(reporters).map((key) => [key, (reporters as Record<string, { name: string, length: number }>)[key]?.length]))).toEqual({
      dot: 1, junit: 1, spec: 0, tap: 1, lcov: 0
    })
    for (const key of ['dot', 'junit', 'tap'] as const) expect(Object.prototype.toString.call(reporters[key])).toBe('[object AsyncGeneratorFunction]')
  })

  it('makes spec and lcov instances when called without new, in object mode on the writing side', () => {
    const spec = reporters.spec()
    const lcov = reporters.lcov()
    expect(spec.constructor.name).toBe('SpecReporter')
    expect(lcov.constructor.name).toBe('LcovReporter')
    expect(typeof spec.pipe).toBe('function')
    // Node's streams say it with `writableObjectMode`; the page's readable-stream 3 keeps it in the stream's state.
    const state = (stream: unknown): { _writableState: { objectMode: boolean }, _readableState: { objectMode: boolean } } => stream as never
    expect(state(spec)._writableState.objectMode).toBe(true)
    expect(state(spec)._readableState.objectMode).toBe(false)
    expect(state(lcov)._writableState.objectMode).toBe(true)
  })

  it('is a plain object', () => {
    expect(Object.getPrototypeOf(reporters)).toBe(Object.prototype)
  })
})
