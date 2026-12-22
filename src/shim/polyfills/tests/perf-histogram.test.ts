// `perf_hooks.createHistogram` against Node's own: the same options and the same values go to Node's native histogram and to the
// shim's, and every read of the two must agree, on seeded random corpora across magnitudes, on repeated values, on values above
// `highest`, on every option and on every argument error.

import { createHistogram as nodeCreateHistogram } from 'node:perf_hooks'
import { inspect as nodeInspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { createHistogram, Histogram, RecordableHistogram } from '../perf-histogram.js'

/** A small seeded generator, so a failing corpus can be run again. */
function seeded (seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Reading = Record<string, unknown>

const PERCENTILES = [0.0001, 0.5, 1, 10, 25, 49.99, 50, 75, 90, 99, 99.9, 99.99, 99.999, 100]

/**
 * Node computes `stddev` as a square root in its native histogram's double arithmetic, and Node built for arm64 (the macOS
 * runners) can answer a few binary digits apart from Node on x64, whose answer the shim gives (812452102621288.4 where x64
 * answers 812452102621288.5). On another architecture than x64, Node's `stddev` is the expected value within 15
 * significant digits, compared with the shim's in full; on x64 every digit must be equal.
 */
function stddevOf (histogram: unknown, value: number): unknown {
  if (process.arch === 'x64' || histogram instanceof Histogram || value === 0 || !Number.isFinite(value)) return value
  return expect.closeTo(value, 14 - Math.floor(Math.log10(Math.abs(value))))
}

/** Everything a histogram answers, as plain data. */
function read (histogram: ReturnType<typeof nodeCreateHistogram>): Reading {
  const out: Reading = {
    count: histogram.count,
    countBigInt: histogram.countBigInt,
    min: histogram.min,
    minBigInt: histogram.minBigInt,
    max: histogram.max,
    maxBigInt: histogram.maxBigInt,
    mean: histogram.mean,
    stddev: stddevOf(histogram, histogram.stddev),
    exceeds: histogram.exceeds,
    exceedsBigInt: histogram.exceedsBigInt,
    percentiles: [...histogram.percentiles],
    percentilesBigInt: [...histogram.percentilesBigInt],
    json: jsonOf(histogram)
  }
  for (const percentile of PERCENTILES) {
    out[`p${percentile}`] = histogram.percentile(percentile)
    out[`pb${percentile}`] = histogram.percentileBigInt(percentile)
  }
  return out
}

/** A histogram's `toJSON()`, with its `stddev` read as `stddevOf` reads it. */
function jsonOf (histogram: unknown): unknown {
  const json = (histogram as { toJSON: () => unknown }).toJSON() as { stddev?: unknown }
  return typeof json?.stddev === 'number' ? { ...json, stddev: stddevOf(histogram, json.stddev) } : json
}

/** The same call on both histograms. */
function both (options: object | undefined): { node: ReturnType<typeof nodeCreateHistogram>, shim: ReturnType<typeof nodeCreateHistogram> } {
  return { node: nodeCreateHistogram(options), shim: createHistogram(options) as unknown as ReturnType<typeof nodeCreateHistogram> }
}

/** What a call throws, as the parts an app reads. */
function thrown (call: () => unknown): { name: string, code: unknown, message: string } | undefined {
  try {
    call()
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: unknown, message: string }
    return { name, code, message }
  }
  return undefined
}

const SPREAD = (random: () => number): number => Math.max(1, Math.floor(2 ** (random() * 47)))

describe('createHistogram answers as Node does', () => {
  it('on an empty histogram', () => {
    for (const options of [undefined, {}, { lowest: 3, highest: 1000 }, { lowest: 1000, highest: 1e6, figures: 2 }, { figures: 1 }]) {
      const { node, shim } = both(options)
      expect(read(shim)).toEqual(read(node))
    }
  })

  it('on the value the library documents: a recorded 123456 reads back as the top of its bucket', () => {
    const { node, shim } = both(undefined)
    node.record(123456)
    shim.record(123456)
    expect(shim.max).toBe(123519)
    expect(read(shim)).toEqual(read(node))
  })

  it('on seeded corpora across magnitudes', () => {
    for (let seed = 1; seed <= 24; seed++) {
      const random = seeded(seed)
      const { node, shim } = both(undefined)
      const size = 1 + Math.floor(random() * 400)
      for (let i = 0; i < size; i++) {
        const value = SPREAD(random)
        node.record(value)
        shim.record(value)
      }
      expect(read(shim), `seed ${seed}`).toEqual(read(node))
    }
  })

  it('on repeated values, and a histogram that holds one value many times', () => {
    const random = seeded(77)
    const { node, shim } = both(undefined)
    for (let i = 0; i < 300; i++) {
      const value = [1, 2, 3, 1000, 123456, 9999999][Math.floor(random() * 6)] as number
      node.record(value)
      shim.record(value)
    }
    expect(read(shim)).toEqual(read(node))
    const [one, other] = [both({ highest: 100000 }), both({ highest: 100000 })]
    for (let i = 0; i < 1000; i++) {
      one.node.record(42)
      one.shim.record(42)
    }
    expect(read(one.shim)).toEqual(read(one.node))
    void other
  })

  it('on values above highest, which are counted as exceeding and leave the rest alone', () => {
    const random = seeded(5)
    for (const options of [{ highest: 1000 }, { highest: 100000, figures: 2 }, { lowest: 100, highest: 10000 }]) {
      const { node, shim } = both(options)
      for (let i = 0; i < 200; i++) {
        const value = SPREAD(random)
        node.record(value)
        shim.record(value)
      }
      expect(shim.exceeds).toBeGreaterThan(0)
      expect(read(shim), JSON.stringify(options)).toEqual(read(node))
    }
  })

  // One case for each shape and each power of two, each with a corpus of its own: a case takes a few milliseconds, where the two loops they
  // replace took a second and held a loaded runner near the test timeout.
  const shapes: Array<[string, object]> = []
  for (let figures = 1; figures <= 5; figures++) {
    shapes.push([`figures ${figures}, highest 5e6`, { figures, highest: 5_000_000 }], [`figures ${figures}, lowest 7, highest 5e6`, { figures, lowest: 7, highest: 5_000_000 }], [`figures ${figures}, lowest 1024, highest 2^40`, { figures, lowest: 1024, highest: 2 ** 40 }])
  }
  it.each(shapes.map(([label, options], at) => [label, options, at] as const))('with every number of figures and a range of lowest and highest: %s', (_label, options, at) => {
    const random = seeded(11 + 1000 * at)
    const { node, shim } = both(options)
    for (let i = 0; i < 250; i++) {
      const value = SPREAD(random)
      node.record(value)
      shim.record(value)
    }
    expect(read(shim), JSON.stringify(options)).toEqual(read(node))
  })

  it.each(Array.from({ length: 52 }, (_, power) => power))('with a lowest of 2^%i, its neighbours and the highest the library can lay out', (power) => {
    const random = seeded(23 + 1000 * power)
    for (const lowest of [2 ** power, 2 ** power + 1, Math.max(1, 2 ** power - 1), 2 ** power + 2, Math.max(1, 2 ** power - 2), Math.max(1, 2 ** power - 3), Math.max(1, Math.floor(2 ** (power + 0.5)))]) {
      const options = { lowest, highest: Number.MAX_SAFE_INTEGER }
      const { node, shim } = both(options)
      for (let i = 0; i < 12; i++) {
        const value = Math.min(Number.MAX_SAFE_INTEGER, Math.max(lowest, Math.floor(lowest * (1 + random() * 40))))
        node.record(value)
        shim.record(value)
      }
      node.record(Number.MAX_SAFE_INTEGER)
      shim.record(Number.MAX_SAFE_INTEGER)
      expect(read(shim), JSON.stringify(options)).toEqual(read(node))
    }
  })

  it('at the top of the range: 2^53 - 1 and the values beside it', () => {
    const { node, shim } = both(undefined)
    for (const value of [2 ** 53 - 1, 2 ** 53 - 2, 2 ** 52, 2 ** 52 + 1, 2 ** 52 - 1, 2 ** 40, 2 ** 31, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 1]) {
      node.record(value)
      shim.record(value)
    }
    expect(read(shim)).toEqual(read(node))
  })

  it('with BigInt options and BigInt values up to an int64', () => {
    const random = seeded(31)
    for (const options of [{ lowest: 1n, highest: 2n ** 62n }, { lowest: 1n, highest: 2n ** 63n - 1n }, { lowest: 1024n, highest: 2n ** 60n, figures: 2 }, { lowest: 5n, highest: 10n }]) {
      const { node, shim } = both(options)
      const high = options.highest
      for (let i = 0; i < 60; i++) {
        const value = BigInt(Math.floor(random() * 2 ** 30)) * BigInt(Math.floor(random() * 2 ** 30)) * BigInt(1 + Math.floor(random() * 6))
        const bounded = value % (high + 1n) + 1n
        node.record(bounded)
        shim.record(bounded)
      }
      node.record(2n ** 62n)
      shim.record(2n ** 62n)
      node.record(2n ** 63n - 1n)
      shim.record(2n ** 63n - 1n)
      expect(read(shim), `${options.lowest} ${options.highest}`).toEqual(read(node))
    }
  })

  it('with a mean whose sum passes 2^63, which the library wraps as an int64', () => {
    const { node, shim } = both({ lowest: 1n, highest: 2n ** 62n })
    for (let i = 0; i < 6; i++) {
      node.record(2n ** 61n)
      shim.record(2n ** 61n)
    }
    expect(read(shim)).toEqual(read(node))
  })

  it('after add, which counts each bucket of the other as its lowest value and carries its counts and exceeds across', () => {
    const random = seeded(41)
    const shapes: [object, object][] = [
      [{ highest: 1000 }, { highest: 100000 }],
      [{ lowest: 1000, highest: 1e6, figures: 2 }, {}],
      [{}, { lowest: 1000, highest: 1e6, figures: 2 }],
      [{ figures: 1, highest: 1e6 }, { figures: 4, highest: 1e9 }]
    ]
    for (const [first, second] of shapes) {
      const a = both(first)
      const b = both(second)
      for (let i = 0; i < 150; i++) {
        const value = SPREAD(random)
        a.node.record(value)
        a.shim.record(value)
        b.node.record(value + i)
        b.shim.record(value + i)
      }
      a.node.add(b.node)
      a.shim.add(b.shim)
      expect(read(a.shim), JSON.stringify([first, second])).toEqual(read(a.node))
      a.node.add(a.node)
      a.shim.add(a.shim)
      expect(read(a.shim)).toEqual(read(a.node))
    }
  })

  it('after reset, and when recorded into again', () => {
    const { node, shim } = both({ highest: 1000 })
    for (const value of [5, 77, 500, 9999]) {
      node.record(value)
      shim.record(value)
    }
    node.reset()
    shim.reset()
    expect(read(shim)).toEqual(read(node))
    node.record(10)
    shim.record(10)
    expect(read(shim)).toEqual(read(node))
  })

  it('on recordDelta: the first call starts the clock, later ones record the time between calls', async () => {
    const shim = createHistogram() as unknown as ReturnType<typeof nodeCreateHistogram>
    shim.recordDelta()
    expect(shim.count).toBe(0)
    await new Promise((resolve) => setTimeout(resolve, 20))
    shim.recordDelta()
    expect(shim.count).toBe(1)
    expect(shim.min).toBeGreaterThan(15e6)
    expect(shim.min).toBeLessThan(2e9)
    shim.reset()
    shim.recordDelta()
    expect(shim.count).toBe(0)
  })
})

describe('createHistogram checks its arguments as Node does', () => {
  const cases: [string, object | null | undefined | number | unknown[] | (() => void)][] = [
    ['null options', null], ['a number as options', 1], ['an array as options', []],
    ['lowest 0', { lowest: 0 }], ['lowest -1', { lowest: -1 }], ['lowest 1.5', { lowest: 1.5 }], ['lowest a string', { lowest: '1' }],
    ['lowest null', { lowest: null }], ['lowest 2^53', { lowest: 2 ** 53 }], ['lowest 2^52 with the default highest', { lowest: 2 ** 52 }],
    ['highest 1', { highest: 1 }], ['highest below twice lowest', { lowest: 3, highest: 5 }], ['highest 2^53', { highest: 2 ** 53 }],
    ['highest NaN', { highest: NaN }], ['highest Infinity', { highest: Infinity }], ['highest a string', { highest: 'x' }], ['highest null', { highest: null }],
    ['highest 2.5', { highest: 2.5 }], ['figures 0', { figures: 0 }], ['figures 6', { figures: 6 }], ['figures 2.5', { figures: 2.5 }],
    ['figures a string', { figures: '3' }], ['figures a bigint', { figures: 3n }], ['figures null', { figures: null }],
    ['a bigint lowest with the default highest', { lowest: 5n }], ['a bigint highest with the default lowest', { highest: 10n }],
    ['a bigint lowest with a number highest', { lowest: 3n, highest: 100 }], ['a number lowest with a bigint highest', { lowest: 3, highest: 100n }],
    ['a function as options', () => {}], ['a bigint highest below twice lowest', { lowest: 5n, highest: 8n }], ['a bigint highest of 1', { lowest: 1n, highest: 1n }]
  ]
  it.each(cases)('%s', (_label, options) => {
    const node = thrown(() => nodeCreateHistogram(options as object))
    expect(node).toBeDefined()
    expect(thrown(() => createHistogram(options))).toEqual(node)
  })

  it('accepts what Node accepts: no options, undefined and the edges of each range', () => {
    for (const options of [undefined, {}, { lowest: undefined, highest: undefined, figures: undefined }, { highest: 2 }, { lowest: 3, highest: 6 }, { figures: 1 }, { figures: 5, highest: 1e6 }, { lowest: 2 ** 51 }, { lowest: 5n, highest: 10n }]) {
      expect(thrown(() => nodeCreateHistogram(options as object))).toBeUndefined()
      expect(thrown(() => createHistogram(options))).toBeUndefined()
    }
  })

  it('refuses a layout the library cannot hold with a RangeError, where Node ends its process', () => {
    for (const options of [{ lowest: 2n ** 56n, highest: 2n ** 62n }, { lowest: 2 ** 45, highest: 2 ** 53 - 1, figures: 5 }, { lowest: 1n, highest: 2n ** 64n }]) {
      expect(() => createHistogram(options)).toThrow(RangeError)
    }
  })

  const recordable = createHistogram()
  const recordCases: [string, unknown][] = [
    ['0', 0], ['-1', -1], ['1.5', 1.5], ['a string', '1'], ['NaN', NaN], ['undefined', undefined], ['2^53', 2 ** 53], ['0n', 0n], ['-1n', -1n], ['2^63 as a bigint', 2n ** 63n], ['2^64 as a bigint', 2n ** 64n], ['null', null]
  ]
  it.each(recordCases)('record(%s)', (_label, value) => {
    const node = nodeCreateHistogram()
    expect(thrown(() => (recordable as unknown as { record: (value: unknown) => void }).record(value))).toEqual(thrown(() => (node as unknown as { record: (value: unknown) => void }).record(value)))
  })

  const percentileCases: [string, unknown][] = [['0', 0], ['101', 101], ['NaN', NaN], ['a string', '5'], ['undefined', undefined], ['100.0001', 100.0001], ['-1', -1], ['Infinity', Infinity]]
  it.each(percentileCases)('percentile(%s) and percentileBigInt(%s)', (_label, value) => {
    const node = nodeCreateHistogram()
    for (const method of ['percentile', 'percentileBigInt'] as const) {
      const call = (histogram: unknown) => () => (histogram as Record<string, (value: unknown) => unknown>)[method]!(value)
      expect(thrown(call(recordable))).toEqual(thrown(call(node)))
    }
  })

  it('add takes only a recordable histogram', () => {
    const node = nodeCreateHistogram()
    for (const other of [undefined, null, {}, 1]) {
      const call = (histogram: unknown) => () => (histogram as { add: (other: unknown) => void }).add(other)
      expect(thrown(call(recordable))?.name).toBe(thrown(call(node))?.name)
      expect(thrown(call(recordable))?.code).toBe(thrown(call(node))?.code)
    }
    expect(thrown(() => (recordable as unknown as { add: (other: unknown) => void }).add({}))?.message).toBe(thrown(() => (node as unknown as { add: (other: unknown) => void }).add({}))?.message)
  })
})

describe('the histogram classes are shaped as Node\'s are', () => {
  const node = nodeCreateHistogram()
  const shim = createHistogram()
  const chain = (value: object): string[] => {
    const names: string[] = []
    for (let proto = Object.getPrototypeOf(value) as object | null; proto !== null; proto = Object.getPrototypeOf(proto) as object | null) names.push((proto as { constructor: { name: string } }).constructor.name)
    return names
  }
  const members = (proto: object): Record<string, unknown> => Object.fromEntries(Reflect.ownKeys(proto).filter((key) => typeof key === 'string').map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(proto, key) as PropertyDescriptor
    return [key, { enumerable: descriptor.enumerable, configurable: descriptor.configurable, writable: descriptor.writable, accessor: descriptor.get !== undefined, length: typeof descriptor.value === 'function' ? (descriptor.value as { length: number }).length : undefined }]
  }))

  it('has the prototype chain, members and attributes of Node\'s RecordableHistogram', () => {
    expect(chain(shim)).toEqual(chain(node))
    expect(members(Object.getPrototypeOf(shim) as object)).toEqual(members(Object.getPrototypeOf(node) as object))
    expect(members(Object.getPrototypeOf(Object.getPrototypeOf(shim)) as object)).toEqual(members(Object.getPrototypeOf(Object.getPrototypeOf(node)) as object))
    expect(Object.keys(shim)).toEqual(Object.keys(node))
    expect(Reflect.ownKeys(shim).map(String)).toEqual(Reflect.ownKeys(node).map(String))
    expect(shim instanceof RecordableHistogram).toBe(true)
    expect(shim instanceof Histogram).toBe(true)
  })

  it('cannot be constructed, and its methods refuse a `this` that is not one', () => {
    expect(thrown(() => new (Object.getPrototypeOf(shim).constructor as new () => unknown)())).toEqual(thrown(() => new (Object.getPrototypeOf(node).constructor as new () => unknown)()))
    const proto = Object.getPrototypeOf(shim) as Record<string, (...args: unknown[]) => unknown>
    const nodeProto = Object.getPrototypeOf(node) as Record<string, (...args: unknown[]) => unknown>
    for (const method of ['record', 'recordDelta', 'add']) {
      expect(thrown(() => proto[method]!.call({}, 1))).toEqual(thrown(() => nodeProto[method]!.call({}, 1)))
    }
    const base = Object.getPrototypeOf(Object.getPrototypeOf(shim)) as Record<string, unknown>
    const nodeBase = Object.getPrototypeOf(Object.getPrototypeOf(node)) as Record<string, unknown>
    for (const key of ['count', 'countBigInt', 'min', 'minBigInt', 'max', 'maxBigInt', 'mean', 'exceeds', 'exceedsBigInt', 'stddev', 'percentiles', 'percentilesBigInt']) {
      const get = (target: Record<string, unknown>) => () => (Object.getOwnPropertyDescriptor(target, key) as PropertyDescriptor).get!.call({})
      expect(thrown(get(base)), key).toEqual(thrown(get(nodeBase)))
    }
    for (const method of ['percentile', 'percentileBigInt', 'reset']) {
      expect(thrown(() => (base[method] as (...args: unknown[]) => unknown).call(undefined, 5)), method).toEqual(thrown(() => (nodeBase[method] as (...args: unknown[]) => unknown).call(undefined, 5)))
    }
    expect(thrown(() => (base.toJSON as () => unknown).call({}))).toEqual(thrown(() => (nodeBase.toJSON as () => unknown).call({})))
  })

  it('cannot be posted: the page\'s structured clone refuses it, where Node\'s histogram arrives as a histogram', () => {
    expect(() => structuredClone(shim)).toThrow()
    const cloned = structuredClone(node) as { constructor: { name: string } }
    expect(cloned.constructor.name).toBe('RecordableHistogram')
  })

  it('answers the same Map on every read of percentiles, and prints as Node\'s histogram does', () => {
    expect(shim.percentiles).toBe(shim.percentiles)
    expect(shim.percentiles).toBeInstanceOf(Map)
    const a = nodeCreateHistogram()
    const b = createHistogram()
    for (const value of [3, 300, 30000]) {
      a.record(value)
      b.record(value)
    }
    expect(nodeInspect(b)).toBe(nodeInspect(a))
    expect(nodeInspect(b, { depth: 0 })).toBe(nodeInspect(a, { depth: 0 }))
    expect(nodeInspect({ inside: b }, { depth: 0 })).toBe(nodeInspect({ inside: a }, { depth: 0 }))
    expect(JSON.stringify(b)).toBe(JSON.stringify(a))
  })
})
