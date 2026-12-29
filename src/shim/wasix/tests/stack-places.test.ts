// Which contexts have a stack that a new one takes over (guest/local/stack-places.ts, contexts.ts).

import { describe, expect, it } from 'vitest'
import { Contexts } from '../guest/local/contexts.js'
import { StackPlaces } from '../guest/local/stack-places.js'
import type { Guest } from '../guest/types.js'
import { random } from './support/memory-programs.js'

describe('stacks by their address', () => {
  it('finds the owners a look at every one would', () => {
    const below = random(7)
    const places = new StackPlaces<{ name: number }>()
    const all = new Map<{ name: number }, { low: number, high: number }>()
    let found = 0
    for (let round = 0; round < 3000; round++) {
      const low = below(4000) * 16384
      const stack = { low, high: Math.min(2 ** 32, low + [4096, 16384, 131_072, 1 << 20, 9 << 20][below(5)]!) }
      const expected = [...all].filter(([, other]) => other.low < stack.high && stack.low < other.high).map(([owner]) => owner)
      const on = places.on(stack)
      expect(on.size).toBe(expected.length)
      for (const owner of expected) expect(on.has(owner)).toBe(true)
      found += on.size
      // Now and then an owner moves or goes.
      const owner = below(4) === 0 ? [...all.keys()][below(all.size + 1)] ?? { name: round } : { name: round }
      places.set(owner, stack)
      all.set(owner, stack)
      if (below(3) === 0) {
        const gone = [...all.keys()][below(all.size)]!
        places.delete(gone)
        all.delete(gone)
      }
    }
    expect(found).toBeGreaterThan(1000)
  })

  it('reaches the last address', () => {
    const places = new StackPlaces<object>()
    const owner = {}
    places.set(owner, { low: 2 ** 32 - 65536, high: 2 ** 32 })
    expect(places.on({ low: 2 ** 32 - 16, high: 2 ** 32 }).has(owner)).toBe(true)
    expect(places.on({ low: 0, high: 65536 }).size).toBe(0)
  })
})

describe('contexts on stacks of the program\'s own', () => {
  const contexts = (): Contexts => new Contexts({ wasm: WebAssembly } as unknown as Guest)

  it('looks at none but those that lie there, however many there are', () => {
    const own = contexts()
    const made = Array.from({ length: 5000 }, (_, index) => {
      const context = own.all.get(own.create(1, () => {}) as bigint)!
      own.ownStack(context, index * 131_072, (index + 1) * 131_072)
      return context
    })
    expect(own.all.size).toBe(5001)
    // Asked of a context, `own` would say that it was looked at.
    let looked = 0
    for (const context of made) {
      const { own: stack } = context
      Object.defineProperty(context, 'own', { get: () => { looked++; return stack }, set: () => {} })
    }
    const next = own.all.get(own.create(1, () => {}) as bigint)!
    own.ownStack(next, 40 * 131_072 + 100, 42 * 131_072)
    expect(made.filter((context) => context.destroyed).map((context) => made.indexOf(context))).toEqual([40, 41])
    expect(looked).toBeLessThan(10)
    expect(own.all.size).toBe(5000)
  })

  it('keeps every one there while they are few, and the running one always', () => {
    const own = contexts()
    const few = Array.from({ length: 200 }, () => own.all.get(own.create(1, () => {}) as bigint)!)
    for (const context of few) own.ownStack(context, 65536, 131_072)
    expect(few.some((context) => context.destroyed)).toBe(false)
    for (let more = 0; more < 100; more++) own.create(1, () => {})
    own.current = few[3]!.id
    const next = own.all.get(own.create(1, () => {}) as bigint)!
    own.ownStack(next, 100_000, 200_000)
    expect(few.filter((context) => !context.destroyed)).toEqual([few[3]])
    // One that is gone is not there any more.
    own.ownStack(own.all.get(own.create(1, () => {}) as bigint)!, 65536, 70_000)
    expect(few[3]!.destroyed).toBe(false)
    expect(next.destroyed).toBe(false)
  })
})
