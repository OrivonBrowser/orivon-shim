// `inspect` and its statics against Node 24.11.1: the Map, Set and class prints that the `util` package got wrong,
// `inspect.custom` and `inspect.defaultOptions`, the `colors` and `styles` tables, the legacy argument forms, and the
// shape of the function itself. Each case reads the shim and Node side by side.

import * as nodeUtil from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { inspect, inspectDefaultOptions } from '../util-inspect.js'
import util from '../util.js'

class Foo {
  a = 1
}

const nodeInspect = nodeUtil.inspect as typeof nodeUtil.inspect & { replDefaults?: unknown }
const shimInspect = inspect as typeof inspect & { custom: symbol, defaultOptions: nodeUtil.InspectOptions, colors: Record<string, [number, number]>, styles: Record<string, string> }

describe('util.inspect', () => {
  it('prints a Map, a Set, a class and an instance as Node does', () => {
    expect(inspect(new Map([[1, 2]]))).toBe('Map(1) { 1 => 2 }')
    expect(inspect(new Set([1, 2]))).toBe('Set(2) { 1, 2 }')
    expect(inspect(Foo)).toBe('[class Foo]')
    expect(inspect(new Foo())).toBe('Foo { a: 1 }')
    for (const value of [new Map([[1, 2]]), new Set([1, 2]), Foo, new Foo()]) expect(inspect(value)).toBe(nodeInspect(value))
  })

  it('has the custom symbol Node has, so a library that tags an object with it is heard', () => {
    expect(shimInspect.custom).toBe(nodeInspect.custom)
    expect(shimInspect.custom).toBe(Symbol.for('nodejs.util.inspect.custom'))
    expect(Object.getOwnPropertyDescriptor(shimInspect, 'custom')).toEqual(Object.getOwnPropertyDescriptor(nodeInspect, 'custom'))
  })

  it('calls a method keyed on Node\'s inspect.custom with the depth, the options and inspect', () => {
    const seen: unknown[][] = []
    const tagged = { [Symbol.for('nodejs.util.inspect.custom')]: (...args: unknown[]) => { seen.push(args); return 'tagged' } }
    expect(inspect(tagged)).toBe('tagged')
    expect(nodeInspect(tagged)).toBe('tagged')
    const [depth, options, passed] = seen[0] as [number, Record<string, unknown>, unknown]
    const [nodeDepth, nodeOptions] = seen[1] as [number, Record<string, unknown>]
    expect([depth, Object.keys(options)]).toEqual([nodeDepth, Object.keys(nodeOptions)])
    expect(passed).toBe(inspect)
  })

  it('has the shape of Node\'s function', () => {
    expect([inspect.name, inspect.length]).toEqual([nodeInspect.name, nodeInspect.length])
    expect(Object.getOwnPropertyNames(shimInspect).sort()).toEqual(Object.getOwnPropertyNames(nodeInspect).sort())
    expect(nodeInspect.replDefaults).toBeUndefined()
    expect((shimInspect as { replDefaults?: unknown }).replDefaults).toBeUndefined()
  })

  it('is the same function on the module and on its default export', () => {
    expect(util.inspect).toBe(inspect)
  })
})

describe('inspect.defaultOptions', () => {
  afterEach(() => {
    nodeInspect.defaultOptions = { depth: 2, compact: 3, breakLength: 80, showHidden: false, colors: false, sorted: false, getters: false, numericSeparator: false, maxArrayLength: 100, maxStringLength: 10000, customInspect: true, showProxy: false }
    shimInspect.defaultOptions = { depth: 2, compact: 3, breakLength: 80, showHidden: false, colors: false, sorted: false, getters: false, numericSeparator: false, maxArrayLength: 100, maxStringLength: 10000, customInspect: true, showProxy: false }
  })

  it('is the settable object Node has, and the descriptor is Node\'s', () => {
    const shimDescriptor = Object.getOwnPropertyDescriptor(shimInspect, 'defaultOptions')!
    const nodeDescriptor = Object.getOwnPropertyDescriptor(nodeInspect, 'defaultOptions')!
    expect([typeof shimDescriptor.get, typeof shimDescriptor.set, shimDescriptor.enumerable, shimDescriptor.configurable]).toEqual([typeof nodeDescriptor.get, typeof nodeDescriptor.set, nodeDescriptor.enumerable, nodeDescriptor.configurable])
    expect(shimInspect.defaultOptions).toBe(inspectDefaultOptions)
    expect(shimInspect.defaultOptions).toEqual(nodeInspect.defaultOptions)
    expect(Object.isSealed(shimInspect.defaultOptions)).toBe(true)
  })

  it('is read on each call, and setting it merges', () => {
    shimInspect.defaultOptions = { depth: 0 }
    expect(inspect({ a: { b: 1 } })).toBe('{ a: [Object] }')
    expect(shimInspect.defaultOptions.compact).toBe(3)
    const value = { a: { b: { c: { d: 1 } } }, longer: 'a string that is long' }
    shimInspect.defaultOptions = { depth: 5, breakLength: 20 }
    nodeInspect.defaultOptions = { depth: 5, breakLength: 20 }
    expect(inspect(value)).toBe(nodeInspect(value))
    expect(inspect(value)).toContain('d: 1')
  })

  it('refuses a value that is no object as Node does', () => {
    for (const value of [null, 1, 'x', undefined]) {
      let mine = ''
      let theirs = ''
      try { shimInspect.defaultOptions = value as never } catch (error) { mine = `${(error as { code: string }).code}: ${(error as Error).message}` }
      try { nodeInspect.defaultOptions = value as never } catch (error) { theirs = `${(error as { code: string }).code}: ${(error as Error).message}` }
      expect(mine).toBe(theirs)
      expect(mine).not.toBe('')
    }
  })
})

describe('inspect.colors and inspect.styles', () => {
  it('are Node\'s tables, aliases included', () => {
    expect(shimInspect.colors).toEqual(nodeInspect.colors)
    expect(Object.getOwnPropertyNames(shimInspect.colors)).toEqual(Object.getOwnPropertyNames(nodeInspect.colors))
    expect(Object.getPrototypeOf(shimInspect.colors)).toBeNull()
    expect(shimInspect.styles).toEqual(nodeInspect.styles)
    expect(Object.getPrototypeOf(shimInspect.styles)).toBeNull()
    for (const alias of ['grey', 'blackBright', 'bgGrey', 'faint', 'crossedout', 'strikeThrough', 'conceal', 'swapColors', 'doubleUnderline']) {
      expect(shimInspect.colors[alias]).toBe(shimInspect.colors[{ grey: 'gray', blackBright: 'gray', bgGrey: 'bgGray', faint: 'dim', crossedout: 'strikethrough', strikeThrough: 'strikethrough', conceal: 'hidden', swapColors: 'inverse', doubleUnderline: 'doubleunderline' }[alias]!])
      expect(Object.getOwnPropertyDescriptor(shimInspect.colors, alias)?.enumerable).toBe(false)
    }
  })

  it('are read when colours are on, so a changed style shows', () => {
    const original = shimInspect.styles.number
    try {
      shimInspect.styles.number = 'red'
      expect(inspect(1, { colors: true })).toBe('\u001b[31m1\u001b[39m')
    } finally {
      shimInspect.styles.number = original!
    }
    expect(inspect(1, { colors: true })).toBe(nodeInspect(1, { colors: true }))
  })

  it('colour every kind the way Node does', () => {
    const value = { n: 1, b: 2n, t: true, u: undefined, z: null, s: 'text', y: Symbol('s'), d: new Date(0), r: /x/, [Symbol('k')]: 1, f () {}, m: new Map([[1, 2]]) }
    expect(inspect(value, { colors: true })).toBe(nodeInspect(value, { colors: true }))
  })
})

describe('the legacy argument forms', () => {
  it('take showHidden, depth and colors in place of an options object', () => {
    const value = { a: { b: { c: { d: 1 } } }, list: [1, 2] }
    for (const args of [[true], [false, 0], [true, null], [false, 1, true], [undefined, undefined, true], [false, 5, false], ['not an object'], [null], [{ depth: 0 }, 5]]) {
      expect(inspect(value, ...args as [never])).toBe(nodeInspect(value, ...args as [never]))
    }
  })

  it('keep unknown options for a custom method to read', () => {
    let mine: unknown
    let theirs: unknown
    const probe = (sink: (value: unknown) => void) => ({ [nodeInspect.custom] (_depth: number, options: Record<string, unknown>) { sink(options.mine); return '' } })
    inspect(probe((value) => { mine = value }), { mine: 7 } as never)
    nodeInspect(probe((value) => { theirs = value }), { mine: 7 } as never)
    expect([mine, theirs]).toEqual([7, 7])
  })
})

describe('a stack printed in colour', () => {
  // A wanted difference from Node 24.11.1, whose own loop runs until memory ends on these lines.
  it('marks a file directly inside node_modules, scoped or not, and ends', () => {
    for (const path of ['left-pad.js', '@scope/name.js', '@name.js']) {
      const error = new Error('x')
      error.stack = `Error: x\n    at https://app.example/node_modules/${path}:1:2`
      expect(inspect(error, { colors: true })).toContain(`${path}:1:2`)
    }
  })
})
