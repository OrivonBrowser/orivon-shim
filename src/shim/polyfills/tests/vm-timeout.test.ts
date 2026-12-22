// `vm`'s `timeout`, the shim beside Node's own `vm` on the same case.

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import shim from '../vm.js'

const node = createRequire(import.meta.url)('node:vm') as typeof import('node:vm')
type Vm = typeof shim
const both: Array<[string, Vm]> = [['node', node as unknown as Vm], ['shim', shim]]

/** What a call gives: its value, or what Node's error says of itself. */
function outcome (call: () => unknown): unknown {
  try {
    return { value: call() }
  } catch (error) {
    const { name, code, message } = error as NodeJS.ErrnoException
    return { name, code, message }
  }
}

const TIMEOUT = 40
const expired = { name: 'Error', code: 'ERR_SCRIPT_EXECUTION_TIMEOUT', message: `Script execution timed out after ${TIMEOUT}ms` }

const endless: Record<string, string> = {
  'a while loop': 'while (true) {}',
  'a for loop with no body': 'for (;;);',
  'a do loop': 'do ; while (true)',
  'a loop with a bare body': 'var i = 0; while (true) i++',
  'a labelled continue': 'outer: for (;;) { for (;;) continue outer }',
  'a for in a for of': 'for (;;) for (const x of [1]) for (const k in { a: 1 }) ;',
  'a loop inside a catch': 'try { throw 1 } catch { while (true) {} }',
  'a loop in a try with a catch around it': 'for (;;) { try { while (true) {} } catch (e) {} }',
  'a catch that would go on': 'try { while (true) {} } catch (e) {} 5',
  'a finally that would return': '(() => { try { while (true) {} } finally { return 5 } })()',
  'a finally that would break out': 'a: try { while (true) {} } finally { break a } 5',
  'recursion that catches its own overflow': 'function f () { try { f() } catch { f() } } f()',
  'a getter': '({ get a () { while (true) {} } }).a',
  'an arrow with an expression body': 'const f = (n) => n || f(n); for (;;) f(1)',
  'an arrow in a class field': 'class A { x = (() => { while (true) {} })() } new A()',
  'a static block': 'class A { static { while (true) {} } }',
  'a strict function': 'function f () { "use strict"\n for (;;) {} } f()',
  'a direct eval': 'eval("while (true) {}")',
  'a loop in a sort comparator': '[2, 1].sort(() => { while (true) {} })'
}

describe('vm timeout', () => {
  for (const [label, code] of Object.entries(endless)) {
    it(`stops ${label}`, () => {
      for (const [, vm] of both) {
        expect(outcome(() => vm.runInNewContext(code, {}, { timeout: TIMEOUT }))).toEqual(expired)
      }
    })
  }

  it('stops a script in the page\'s own context, and a Script run again', () => {
    for (const [, vm] of both) {
      expect(outcome(() => vm.runInThisContext('for (;;) {}', { timeout: TIMEOUT }))).toEqual(expired)
      const script = new vm.Script('n > 0 && eval("for (;;) {}"); 7')
      expect(script.runInNewContext({ n: 0 }, { timeout: TIMEOUT })).toBe(7)
      expect(outcome(() => script.runInNewContext({ n: 1 }, { timeout: TIMEOUT }))).toEqual(expired)
      expect(script.runInNewContext({ n: 0 })).toBe(7)
    }
  })

  it('stops code the context\'s own Function makes', () => {
    for (const [, vm] of both) {
      expect(outcome(() => vm.runInNewContext('new Function("for (;;) {}")()', {}, { timeout: TIMEOUT }))).toEqual(expired)
    }
  })

  it('gives a script that ends in time the value it gives with no timeout', () => {
    const cases = [
      'var i = 0; while (i < 3) i++',
      'var i = 0; do ++i; while (i < 3)',
      'for (var i = 0; i < 3; i++) { i * 10 }',
      'for (var i = 0; i < 3; i++) {}',
      'var i = 0; while (i < 3) { i++; var x = 1 }',
      'try { 1 } catch { 2 } finally { 3 }',
      'try { throw 1 } catch (e) { e + 1 }',
      'const f = x => y => ({ x, y }); JSON.stringify(f(1)(2))',
      'let s = ""; for (const c of "abc") for (var j = 0; j < 2; j++) s += c; s',
      '"use strict"\nfunction f () { "use strict"\n return typeof this } f.call(undefined)',
      'const g = (a) => (a, a + 1); [1].map(g)[0]',
      'eval("var n = 0; while (n < 4) n++; n")',
      'class B extends Array { constructor () { super(); for (;;) break } } new B().length',
      'const o = { f: () => 1 }; o.f.name',
      'function* g () { try { yield 1 } finally {} } [...g()].length'
    ]
    for (const code of cases) {
      const plain = node.runInNewContext(code) as unknown
      expect(outcome(() => shim.runInNewContext(code, {}, { timeout: 1000 })), code).toEqual({ value: plain })
    }
  })

  // The engine makes the thrown error a rejection of the async function's promise, which Node's termination never settles.
  it('stops a loop inside an async function, whose promise then rejects', async () => {
    for (const [name, vm] of both) {
      const sandbox: { results?: Promise<unknown> } = {}
      expect(outcome(() => vm.runInNewContext('results = (async () => { while (true) {} })(); 1', sandbox, { timeout: TIMEOUT }))).toEqual(expired)
      if (name === 'shim') await expect(sandbox.results).rejects.toMatchObject({ code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' })
    }
  })

  it('lets a script catch the timeout of a run it started, and not its own', () => {
    for (const [, vm] of both) {
      const inner = `try { vm.runInNewContext("for (;;) {}", {}, { timeout: ${TIMEOUT / 2} }) } catch (e) { e.code }`
      expect(vm.runInNewContext(inner, { vm }, { timeout: 1000 })).toBe('ERR_SCRIPT_EXECUTION_TIMEOUT')
      const outer = 'try { vm.runInNewContext("for (;;) {}", {}, { timeout: 5000 }) } catch (e) {} 1'
      expect(outcome(() => vm.runInNewContext(outer, { vm }, { timeout: TIMEOUT }))).toEqual(expired)
    }
  })

  it('leaves a function free once the run that made it has ended', () => {
    for (const [, vm] of both) {
      const f = vm.runInNewContext('(function () { const s = Date.now(); while (Date.now() - s < 60) {} return 7 })', {}, { timeout: 20 }) as () => number
      expect(f()).toBe(7)
    }
  })

  it('keeps the line a stack names', () => {
    const code = 'var x = 0\nfor (;;) x++\n;[1].map(n => missing)'
    for (const [, vm] of both) {
      const stack = (() => {
        try {
          vm.runInNewContext('var a = 1\nfor (var i = 0; i < 2; i++) a++\n;[1].map(n => missing)', {}, { timeout: 1000, filename: 'here.js' })
        } catch (error) { return (error as Error).stack ?? '' }
        return code
      })()
      expect(stack).toContain('here.js:3:')
    }
  })

  it('takes breakOnSigint as Node does', () => {
    for (const [, vm] of both) {
      expect(vm.runInThisContext('1 + 1', { breakOnSigint: true, timeout: 1000 })).toBe(2)
      expect(outcome(() => vm.runInThisContext('1', { breakOnSigint: 'a' as unknown as boolean }))).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    }
  })
})
