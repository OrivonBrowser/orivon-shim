// The `vm` module target: importing it succeeds, what is true on the page answers truly, and what needs a second realm
// refuses by name when used.

import { describe, expect, it } from 'vitest'
import vm, { Script, compileFunction, createContext, isContext, runInNewContext, runInThisContext } from '../vm.js'

const refusal = (api: string, reason: string): unknown => expect.objectContaining({ name: 'OrivonShimError', api, reason })

describe('vm', () => {
  it('runs code in the page\'s own context', () => {
    ;(globalThis as { vmProbe?: number }).vmProbe = 20
    try {
      expect(runInThisContext('vmProbe + 22')).toBe(42)
      expect(new Script('typeof globalThis').runInThisContext()).toBe('object')
      expect(vm.runInThisContext('var vmDeclared = 1; vmDeclared')).toBe(1)
    } finally {
      delete (globalThis as { vmProbe?: number }).vmProbe
      delete (globalThis as { vmDeclared?: number }).vmDeclared
    }
  })

  it('compiles a function with its parameters', () => {
    expect(compileFunction('return a * b', ['a', 'b'])(6, 7)).toBe(42)
  })

  it('refuses a context of its own by name, and reports that nothing is one', () => {
    expect(isContext({})).toBe(false)
    expect(() => createContext()).toThrow(refusal('vm.createContext', 'unimplemented'))
    expect(() => runInNewContext()).toThrow(refusal('vm.runInNewContext', 'unimplemented'))
    expect(() => new Script('1').runInNewContext()).toThrow(refusal('vm.Script.runInNewContext', 'unimplemented'))
    expect(() => compileFunction('return 1', [], { contextExtensions: [{}] })).toThrow(refusal('vm.compileFunction with a context', 'unimplemented'))
  })
})
