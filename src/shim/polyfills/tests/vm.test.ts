// The `vm` module target on the page: code runs in the page's own context or in a context, a function is compiled with
// its parameters, extensions and context. The cases that hold each member to Node's own `vm` are in vm-context.test.ts,
// vm-function.test.ts, vm-memory.test.ts and vm-constants.test.ts.

import { describe, expect, it } from 'vitest'
import vm, { Script, compileFunction, createContext, isContext, runInNewContext, runInThisContext } from '../vm.js'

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

  it('makes contexts: nothing is one until createContext makes it, and code runs on its sandbox; compileFunction takes a context and extensions', () => {
    expect(isContext({})).toBe(false)
    const sandbox = createContext({ n: 20 })
    expect(isContext(sandbox)).toBe(true)
    expect(vm.runInContext('n + 22', sandbox)).toBe(42)
    expect(runInNewContext('n * 2', { n: 21 })).toBe(42)
    expect(new Script('n * 2').runInNewContext({ n: 21 })).toBe(42)
    expect(compileFunction('return n + m', [], { parsingContext: sandbox, contextExtensions: [{ m: 22 }] })()).toBe(42)
    expect(compileFunction('return m', [], { contextExtensions: [{ m: 42 }] })()).toBe(42)
  })
})
