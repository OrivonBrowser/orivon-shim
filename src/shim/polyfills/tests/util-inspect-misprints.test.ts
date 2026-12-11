// `util.inspect` is the util package's: it prints a `Map` and a `Set` as `{}` and a class by its function name, where
// Node prints the entries and `[class Foo]`. `inspect.custom` and `inspect.defaultOptions` read `undefined`, so a
// library that tags an object with Node's `inspect.custom` is not heard. Each case reads the shim and Node side by
// side.

import { inspect as nodeInspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { inspect } from '../util.js'

class Foo {
  a = 1
}

describe('util.inspect', () => {
  it('prints a Map as {}, a Set as {}, and a class as a function', () => {
    expect(inspect(new Map([[1, 2]]))).toBe('{}')
    expect(nodeInspect(new Map([[1, 2]]))).toBe('Map(1) { 1 => 2 }')
    expect(inspect(new Set([1, 2]))).toBe('{}')
    expect(nodeInspect(new Set([1, 2]))).toBe('Set(2) { 1, 2 }')
    expect(inspect(Foo)).toBe('[Function: Foo]')
    expect(nodeInspect(Foo)).toBe('[class Foo]')
  })

  it('leaves out the class name of an instance', () => {
    expect(inspect(new Foo())).toBe('{ a: 1 }')
    expect(nodeInspect(new Foo())).toBe('Foo { a: 1 }')
  })

  it('has no custom symbol and no defaultOptions', () => {
    const shim = inspect as unknown as { custom?: unknown, defaultOptions?: unknown }
    expect(shim.custom).toBeUndefined()
    expect(shim.defaultOptions).toBeUndefined()
    expect(typeof (nodeInspect as unknown as { custom: unknown }).custom).toBe('symbol')
    expect(typeof (nodeInspect as unknown as { defaultOptions: unknown }).defaultOptions).toBe('object')
  })

  it('does not call a method keyed on Node\'s inspect.custom', () => {
    const tagged = { [Symbol.for('nodejs.util.inspect.custom')]: () => 'tagged' }
    expect(nodeInspect(tagged)).toBe('tagged')
    expect(inspect(tagged)).not.toBe('tagged')
  })

  it('prints a plain object and an array as Node does', () => {
    expect(inspect({ a: 1, b: [1, 2] })).toBe(nodeInspect({ a: 1, b: [1, 2] }))
  })
})
