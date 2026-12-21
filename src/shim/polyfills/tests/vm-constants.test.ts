// `vm.constants` is Node 24's own object, read here from Node's `vm` beside the shim's: the two symbols carry Node's
// descriptions, the object is frozen with no prototype, and its properties are listed in Node's order.

import nodeVm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { DONT_CONTEXTIFY, USE_MAIN_CONTEXT_DEFAULT_LOADER, constants } from '../vm-constants.js'

/** What an object's shape says, with each symbol value reduced to its description so two copies of a symbol compare equal. */
function shape (object: object): unknown {
  return {
    frozen: Object.isFrozen(object),
    sealed: Object.isSealed(object),
    extensible: Object.isExtensible(object),
    prototype: Object.getPrototypeOf(object),
    names: Object.getOwnPropertyNames(object),
    symbols: Object.getOwnPropertySymbols(object),
    descriptors: Object.entries(Object.getOwnPropertyDescriptors(object)).map(([name, descriptor]) => [
      name,
      { ...descriptor, value: typeof descriptor.value === 'symbol' ? `Symbol(${descriptor.value.description})` : descriptor.value }
    ])
  }
}

describe('vm.constants', () => {
  it('is frozen with no prototype, holding the two symbols in Node\'s order and with Node\'s descriptors', () => {
    expect(shape(constants)).toEqual(shape(nodeVm.constants))
    expect(Object.getOwnPropertyNames(constants)).toEqual(['USE_MAIN_CONTEXT_DEFAULT_LOADER', 'DONT_CONTEXTIFY'])
    expect(Object.getPrototypeOf(constants)).toBeNull()
  })

  it('holds symbols with Node\'s descriptions, that no registry owns', () => {
    expect(constants.USE_MAIN_CONTEXT_DEFAULT_LOADER).toBe(USE_MAIN_CONTEXT_DEFAULT_LOADER)
    expect(constants.DONT_CONTEXTIFY).toBe(DONT_CONTEXTIFY)
    for (const name of ['USE_MAIN_CONTEXT_DEFAULT_LOADER', 'DONT_CONTEXTIFY'] as const) {
      const shim = constants[name]
      // The type declarations call these numbers; Node's own are symbols, as the shape comparison above shows.
      const node = (nodeVm.constants as unknown as Record<string, symbol>)[name] as symbol
      expect(typeof shim).toBe('symbol')
      expect(shim.description).toBe(node.description)
      expect(Symbol.keyFor(shim)).toBe(Symbol.keyFor(node))
    }
  })

  it('refuses a write, a new property and a delete as Node does (a TypeError in strict code)', () => {
    const write = (object: Record<string, unknown>): string[] => ['USE_MAIN_CONTEXT_DEFAULT_LOADER', 'extra'].map((name) => {
      try { object[name] = 1 } catch (error) { return (error as Error).constructor.name }
      return 'silent'
    })
    expect(write(constants as unknown as Record<string, unknown>)).toEqual(write(nodeVm.constants as unknown as Record<string, unknown>))
    expect(() => { delete (constants as { DONT_CONTEXTIFY?: symbol }).DONT_CONTEXTIFY }).toThrow(TypeError)
  })
})
