// `vm` contexts, against Node's own `vm`: every case below runs the same function on the local `node:vm` and on the
// shim's, and the two answers must read alike; the differences a page cannot close are asserted one by one at the end.

import nodeVm from 'node:vm'
import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import * as shimVm from '../vm.js'
import { contextRecordOf, evaluateIn, functionIn, scopeOf } from '../vm-context.js'

type Vm = typeof nodeVm

/** What a case produced, as one string: its value, or the error it threw with its class, code and message. */
function show (fn: (vm: Vm) => unknown, vm: Vm): string {
  try {
    const value = fn(vm)
    return typeof value === 'string' ? value : inspect(value, { depth: 2 })
  } catch (error) {
    const thrown = error as { constructor: { name: string }, code?: string, message: string }
    return `THROW ${thrown.constructor.name} ${thrown.code === undefined ? '' : `[${thrown.code}] `}${thrown.message}`
  }
}

const shim = shimVm as unknown as Vm

function same (label: string, fn: (vm: Vm) => unknown): void {
  it(label, () => {
    expect(show(fn, shim)).toBe(show(fn, nodeVm))
  })
}

describe('createContext and isContext', () => {
  same('createContext returns the object it was given, and twice the same', (vm) => {
    const sandbox = {}
    return [vm.createContext(sandbox) === sandbox, vm.createContext(sandbox) === sandbox, vm.isContext(sandbox), vm.isContext({})]
  })
  same('a frozen object, a null-prototype one, an array and a Map are contexts', (vm) => [Object.freeze({}), Object.create(null), [1, 2], new Map()].map((object) => vm.isContext(vm.createContext(object))))
  same('isContext of a number', (vm) => vm.isContext(1 as never))
  same('isContext of nothing', (vm) => (vm.isContext as () => boolean)())
  same('isContext of null', (vm) => vm.isContext(null as never))
  same('isContext of a function', (vm) => vm.isContext((() => 1) as never))
  same('createContext of a string', (vm) => vm.createContext('x' as never))
  same('createContext of null', (vm) => vm.createContext(null as never))
  same('createContext of a function', (vm) => vm.createContext((() => 1) as never))
  same('createContext of nothing makes an object', (vm) => inspect(vm.createContext()))
  same('createContext with options that are not an object', (vm) => vm.createContext({}, 'x' as never))
  same('createContext with null options', (vm) => vm.createContext({}, null as never))
  same('createContext with a name that is not a string', (vm) => vm.createContext({}, { name: 5 } as never))
  same('createContext with an origin that is not a string', (vm) => vm.createContext({}, { origin: 5 } as never))
  same('createContext with codeGeneration that is not an object', (vm) => vm.createContext({}, { codeGeneration: 'x' } as never))
  same('createContext with a bad microtaskMode', (vm) => vm.createContext({}, { microtaskMode: 'x' } as never))
  same('this of a context made with DONT_CONTEXTIFY is the object itself', (vm) => {
    const global = vm.createContext(vm.constants.DONT_CONTEXTIFY as never)
    return [vm.runInContext('this', global) === global, vm.runInContext('var q = 1; this.q', global), (global as { q?: number }).q]
  })
  it('createContext(DONT_CONTEXTIFY) makes an ordinary object that is its own global', () => {
    for (const vm of [shim, nodeVm]) {
      const global = vm.createContext(vm.constants.DONT_CONTEXTIFY as never)
      expect([typeof global, vm.isContext(global), vm.runInContext('globalThis', global) === global]).toEqual(['object', true, true])
    }
  })
  same('a symbol that only reads like DONT_CONTEXTIFY is not it', (vm) => [Symbol('vm_context_no_contextify'), Symbol.for('vm_context_no_contextify')].map((symbol) => show(() => vm.createContext(symbol as never), vm)))
  same('a symbol that only reads like the main-context loader is not it', (vm) => show(() => new vm.Script('1', { importModuleDynamically: Symbol('vm_dynamic_import_main_context_default') as never }), vm))
  it('reads the symbols of its own vm.constants, never the host\'s that read alike', () => {
    expect(() => shim.createContext(nodeVm.constants.DONT_CONTEXTIFY as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => new shim.Script('1', { importModuleDynamically: nodeVm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })
})

describe('what a context shows', () => {
  same('this and globalThis are one object, and it is not the sandbox', (vm) => {
    const sandbox = vm.createContext({})
    return [vm.runInContext('this === globalThis', sandbox), vm.runInContext('this', sandbox) === sandbox]
  })
  same('a top-level var and a function declaration become properties of the sandbox', (vm) => {
    const sandbox = vm.createContext({ a: 1 })
    vm.runInContext('var v1 = 1; function f1() { return 2 }', sandbox)
    return [Object.keys(sandbox).sort(), Object.getOwnPropertyDescriptor(sandbox, 'v1'), Object.getOwnPropertyDescriptor(sandbox, 'f1')?.enumerable]
  })
  same('a var with no initialiser leaves the sandbox alone', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('var v', sandbox)
    return ['v' in sandbox, vm.runInContext('typeof v', sandbox)]
  })
  same('let, const and class persist across runs and are not properties of the sandbox', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('let q = 3; const cc = 4; class K {}', sandbox)
    return [vm.runInContext('typeof q + typeof cc + typeof K', sandbox), Object.keys(sandbox)]
  })
  same('a let holds its value across runs and a closure over it sees later writes', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('let c = 1; function inc() { return ++c }', sandbox)
    vm.runInContext('c = 10', sandbox)
    return vm.runInContext('inc()', sandbox)
  })
  same('a let shadows a sandbox property of the same name', (vm) => {
    const sandbox = vm.createContext({ q: 'sandbox' })
    return [vm.runInContext('let q = 1; q', sandbox), sandbox.q, vm.runInContext('q', sandbox)]
  })
  same('a let declared twice in one context is a SyntaxError', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('let q = 1', sandbox)
    return vm.runInContext('let q = 2', sandbox)
  })
  same('a var after a let of the same name is a SyntaxError', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('let q = 1', sandbox)
    return vm.runInContext('var q = 2', sandbox)
  })
  same('a let after a var of the same name is a SyntaxError', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('var vv = 1', sandbox)
    return vm.runInContext('let vv = 2', sandbox)
  })
  same('a const assigned in a later run throws', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('const c = 1', sandbox)
    return vm.runInContext('c = 2', sandbox)
  })
  same('a let that is declared before a throw stays', (vm) => {
    const sandbox = vm.createContext({})
    try { vm.runInContext('let z1 = 1; throw new Error("x")', sandbox) } catch { /* expected */ }
    return vm.runInContext('typeof z1', sandbox)
  })
  same('a let in a block is not visible outside it', (vm) => vm.runInNewContext('{ let b = 1 }; typeof b'))
  same('a sloppy assignment to an undeclared name creates a sandbox property', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('zzz = 5', sandbox)
    return [sandbox, 'zzz' in globalThis]
  })
  same('a strict assignment to an undeclared name throws', (vm) => vm.runInContext('"use strict"; yyy = 5', vm.createContext({})))
  same('reading an undeclared name throws', (vm) => vm.runInContext('xxx', vm.createContext({})))
  same('typeof an undeclared name is undefined', (vm) => vm.runInContext('typeof xxx', vm.createContext({})))
  same('a getter on the sandbox is called', (vm) => vm.runInContext('gg', vm.createContext({ get gg () { return 42 } })))
  same('a getter that throws reads as an undeclared name', (vm) => vm.runInContext('bad', vm.createContext({ get bad () { throw new Error('boom') } })))
  same('a frozen sandbox ignores a sloppy assignment and still declares a var', (vm) => {
    const sandbox = vm.createContext(Object.freeze({ a: 1 }))
    vm.runInContext('a = 2', sandbox)
    return [sandbox.a, vm.runInContext('var nn = 1; nn', sandbox), 'nn' in sandbox]
  })
  same('a frozen sandbox makes a strict assignment throw a TypeError', (vm) => {
    try { vm.runInContext('"use strict"; a = 2', vm.createContext(Object.freeze({ a: 1 }))) } catch (error) { return (error as Error).constructor.name }
    return 'no error'
  })
  same('deleting a sandbox property is seen at the next lookup', (vm) => {
    const sandbox = vm.createContext({ dd: 1 })
    vm.runInContext('1', sandbox)
    delete (sandbox as { dd?: number }).dd
    return vm.runInContext('typeof dd', sandbox)
  })
  same('globalThis.k = 1 lands on the sandbox', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('globalThis.k = 1', sandbox)
    return sandbox
  })
  same('eval and new Function work, and Function sees the context as this', (vm) => {
    const sandbox = vm.createContext({ a: 3 })
    return [vm.runInContext('eval("a + 1")', sandbox), vm.runInContext('new Function("return this")() === this', sandbox), vm.runInContext('Function("return a")()', sandbox)]
  })
  same('async functions and promises work', (vm) => vm.runInNewContext('(async () => 1)() instanceof Promise && typeof Promise.resolve(1).then'))
  same('with, a label and a plain function call', (vm) => [vm.runInNewContext('with ({a: 5}) { a }'), vm.runInNewContext('lab: { 1; break lab; }'), vm.runInNewContext('function f () { return this }; f() === globalThis')])
  same('arguments at the top level', (vm) => [vm.runInNewContext('typeof arguments'), vm.runInNewContext('typeof argumentsX')])
  same('a sandbox property marked unscopable is still found', (vm) => vm.runInContext('typeof hid', vm.createContext({ [Symbol.unscopables]: { hid: true }, hid: 1 } as never)))
  same('a sandbox that inherits properties', (vm) => vm.runInContext('inherited', vm.createContext(Object.create({ inherited: 5 }))))
  same('a null-prototype sandbox still shows the intrinsics', (vm) => {
    const sandbox = vm.createContext(Object.create(null))
    return [vm.runInContext('typeof Array', sandbox), vm.runInContext('var x1 = 1; x1', sandbox)]
  })
  same('an array and a Map as sandboxes', (vm) => [vm.runInContext('this.length', vm.createContext([1, 2])), vm.runInContext('typeof get', vm.createContext(new Map()))])
  same('a sandbox property shadows an intrinsic', (vm) => vm.runInContext('Array', vm.createContext({ Array: 'mine' })))
  same('undefined cannot be shadowed', (vm) => vm.runInContext('undefined', vm.createContext({ undefined: 'mine' })))
  same('a script assigns to an intrinsic by name', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('Array = 5', sandbox)
    return [sandbox.Array, vm.runInContext('typeof Array', sandbox)]
  })
  same('Object.keys and JSON.stringify of the global list only the sandbox', (vm) => [vm.runInContext('Object.keys(globalThis).join()', vm.createContext({ a: 1 })), vm.runInContext('JSON.stringify(globalThis)', vm.createContext({ a: 1 }))])
  same('in finds the intrinsics and what the sandbox inherits', (vm) => [vm.runInContext('"a" in this', vm.createContext({ a: 1 })), vm.runInContext('"toString" in this', vm.createContext({})), vm.runInContext('"Array" in this', vm.createContext({})), vm.runInContext('"fetch" in this', vm.createContext({}))])
  same('the names a fresh context holds', (vm) => vm.runInNewContext('Object.getOwnPropertyNames(globalThis).sort().join(",")'))
  same('the page\'s own globals are absent', (vm) => vm.runInNewContext('["window","document","fetch","setTimeout","orivon","process","require","Buffer","URL","TextEncoder","queueMicrotask","structuredClone","performance","module","exports","global","setImmediate","AbortController","atob","navigator","crypto"].map(n => n + ":" + typeof globalThis[n]).join(" ")'))
  same('reading a page global by name throws or is undefined, but typeof is undefined', (vm) => vm.runInNewContext('typeof process + typeof fetch + typeof orivon'))
  same('console is an object whose methods print nothing', (vm) => vm.runInNewContext('typeof console + typeof console.log + String(console.log("x")) + Object.keys(console).join(",")'))
  same('a sandbox console is the one used', (vm) => vm.runInContext('console === this.console', vm.createContext({ console })))
  same('the intrinsics are not enumerable on the global', (vm) => vm.runInNewContext('JSON.stringify(Object.getOwnPropertyDescriptor(globalThis, "Array")) + JSON.stringify(Object.getOwnPropertyDescriptor(globalThis, "console"))'))
  same('the completion value of declarations', (vm) => {
    const sandbox = vm.createContext({})
    return [vm.runInContext('var a = 1', sandbox), vm.runInContext('let b = 1', sandbox), vm.runInContext('function f(){}', sandbox), vm.runInContext('1; var z = 2', sandbox), vm.runInContext('1; let y = 2', sandbox), vm.runInContext('if (true) { 3 }', sandbox)]
  })
  same('a function hoisted before its declaration', (vm) => vm.runInContext('f(); function f() { return 1 }', vm.createContext({})))
  same('a function declared again replaces the first', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('function f () { return 1 }', sandbox)
    vm.runInContext('function f () { return 2 }', sandbox)
    return vm.runInContext('f()', sandbox)
  })
  same('a function called through a sandbox method sees the global as this', (vm) => {
    const sandbox: { cb?: () => unknown } = {}
    vm.createContext(sandbox)
    sandbox.cb = function () { return this === sandbox }
    return [vm.runInContext('cb()', sandbox), vm.runInContext('this.cb() === this', sandbox)]
  })
  same('a strict script declares its vars and functions on the sandbox', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('"use strict"; var sv = 1; function sf() {}', sandbox)
    return [Object.keys(sandbox).sort(), vm.runInContext('"use strict"; let sl = 1; typeof sl', sandbox)]
  })
  same("a property that holds the sandbox reads as the context's global", (vm) => {
    const sandbox = vm.createContext({}) as Record<string, unknown>
    sandbox.global = sandbox
    return vm.runInContext('[global === globalThis, global === this, globalThis.global === this]', sandbox)
  })
  same('a strict var statement completes with nothing, patterns included', (vm) => {
    const sandbox = vm.createContext({})
    const values = ['var a = 1', 'var b', 'var c = 2, d = 3', 'var { p, q: [r] } = { p: 4, q: [5] }', 'if (true) var w = 6', 'for (var i = 0; i < 2; i++) i'].map((line) => vm.runInContext('"use strict"; void 0;\n' + line, sandbox))
    return [values, vm.runInContext('[a, b, c, d, p, r, w, i]', sandbox)]
  })
  same('a function declared over a property writes it as an assignment does, and is silent when that is refused', (vm) => {
    const written: unknown[] = []
    const held: PropertyDescriptor[] = [{ get: () => 1, set: (value) => { written.push(typeof value) } }, { get: () => 1 }, { value: 1, writable: false }]
    return ['', '"use strict"; void 0;\n'].flatMap((prologue) => held.map((descriptor) => {
      // orivon:locked-global -- a property of the test's own sandbox object, locked on purpose
      const sandbox = vm.createContext(Object.defineProperty({}, 'held', { configurable: true, enumerable: true, ...descriptor }))
      return [vm.runInContext(prologue + 'function held () {} typeof held', sandbox), written.length]
    }))
  })
  same('a for loop var and a var in a block', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('{ var inner = 1 } for (var i = 0; i < 2; i++) {}', sandbox)
    return Object.keys(sandbox).sort()
  })
  same('a destructuring let and const', (vm) => {
    const sandbox = vm.createContext({})
    vm.runInContext('let { a, b: [c, ...d] } = { a: 1, b: [2, 3, 4] }; const [e, f = 5] = [6]', sandbox)
    return vm.runInContext('[a, c, d, e, f]', sandbox)
  })
  same('the same Script run in two contexts', (vm) => {
    const script = new vm.Script('count = (typeof count === "number" ? count : 0) + 1')
    const a = vm.createContext({})
    const b = vm.createContext({})
    script.runInContext(a)
    script.runInContext(a)
    script.runInContext(b)
    return [a.count, b.count]
  })
  same('a Script with a let run twice in one context', (vm) => {
    const script = new vm.Script('let cc2 = 1')
    const sandbox = vm.createContext({})
    script.runInContext(sandbox)
    return script.runInContext(sandbox)
  })
  same('a Script with a let run in two new contexts', (vm) => {
    const script = new vm.Script('let cc2 = 1')
    return [script.runInNewContext(), script.runInNewContext()]
  })
  same('this.constructor.constructor reaches the Function of the sandbox\'s realm', (vm) => vm.runInContext('x.constructor.constructor("return typeof process")()', vm.createContext({ x: {} })))
  same('a let read before its declaration, in the same run', (vm) => vm.runInNewContext('typeof q; let q = 1'))
  same('a function declared in a context and called from the host sees the context', (vm) => {
    const sandbox = vm.createContext({ a: 3 })
    const f = vm.runInContext('(function () { return typeof a + typeof b })', sandbox) as () => string
    sandbox.b = 1
    return f()
  })
  same('Function made inside a context reads as the engine writes it', (vm) => vm.runInNewContext('typeof Function + Function.name + Function("a", "b", "return a").toString() + Function("return 1").name'))
  same('a function and Function inside a context are a Function', (vm) => vm.runInNewContext('(function(){}) instanceof Function && Function.prototype === Object.getPrototypeOf(function(){})'))
  same('an async function reads a name the script declares after it ran', (vm) => {
    const sandbox = vm.createContext({})
    const promise = vm.runInContext('var later = 0; async function run () { await null; later = 5; return typeof helper }; function helper() {}; run()', sandbox) as Promise<string>
    return promise.then((kind) => [kind, sandbox.later])
  })
  same('a CommonJS wrapper made in a context and called by the host', (vm) => {
    const wrapper = vm.runInNewContext('(function (exports, module) { module.exports = [typeof require, typeof exports, typeof console] })', {}) as (exports: object, module: { exports?: unknown }) => void
    const module: { exports?: unknown } = {}
    wrapper({}, module)
    return module.exports
  })
  same('a syntax error', (vm) => vm.runInNewContext('var ;'))
  same('a let declared twice in one script', (vm) => vm.runInNewContext('let x = 1; let x = 2'))
  same('top-level await, return, yield and import.meta', (vm) => [vm.runInNewContext, vm.runInNewContext, vm.runInNewContext, vm.runInNewContext].map((run, index) => show(() => run(['await 1', 'return 1', 'yield 1', 'import.meta'][index] as string), vm)))
})

describe('the entry points the rest of the module builds on', () => {
  it('contextRecordOf finds what createContext made, and nothing else', () => {
    const sandbox = shimVm.createContext({ a: 1 })
    expect(contextRecordOf(sandbox)?.sandbox).toBe(sandbox)
    expect(contextRecordOf({})).toBeUndefined()
    expect(contextRecordOf(1)).toBeUndefined()
    expect(contextRecordOf(null)).toBeUndefined()
  })

  it('evaluateIn runs code in the record, with the options the Script methods give it', () => {
    const sandbox = shimVm.createContext({ a: 20 })
    const record = contextRecordOf(sandbox)!
    expect(evaluateIn(record, 'var b = a + 22; b')).toBe(42)
    expect((sandbox as { b?: number }).b).toBe(42)
    try { evaluateIn(record, '\nnull.x', { filename: 'api.js', lineOffset: 4 }) } catch (error) { expect((error as Error).stack).toMatch(/api\.js:6:6/) }
  })

  it('scopeOf is the object `this` and `globalThis` are in the context', () => {
    const sandbox = shimVm.createContext({})
    const record = contextRecordOf(sandbox)!
    expect(evaluateIn(record, 'this')).toBe(scopeOf(record))
    expect(evaluateIn(record, 'globalThis')).toBe(scopeOf(record))
    scopeOf(record).constructor // the global answers like the sandbox it stands in front of
    expect((scopeOf(record) as { added?: number }).added).toBeUndefined()
    ;(scopeOf(record) as { added?: number }).added = 1
    expect((sandbox as { added?: number }).added).toBe(1)
  })

  it('functionIn makes a function over the context, written as Function writes it', () => {
    const sandbox = shimVm.createContext({ c: 100 })
    const record = contextRecordOf(sandbox)!
    const add = functionIn(record, ['a', 'b'], 'return a + b + c')
    expect(add(1, 2)).toBe(103)
    expect(add.toString()).toBe('function anonymous(a,b\n) {\nreturn a + b + c\n}')
    expect(add.name).toBe('anonymous')
    expect(functionIn(record, [], 'return this')()).toBe(scopeOf(record))
    expect(functionIn(record, [], '"use strict"; return this')()).toBeUndefined()
    expect(() => functionIn(record, [], 'return ;;;{')).toThrow(SyntaxError)
    functionIn(record, [], 'undeclaredByFunction = 5')()
    expect((sandbox as { undeclaredByFunction?: number }).undeclaredByFunction).toBe(5)
    expect('undeclaredByFunction' in globalThis).toBe(false)
  })

  it('the names the engine adds to a script\'s text never reach the sandbox or the page', () => {
    const sandbox = shimVm.createContext({})
    shimVm.runInContext('let a = 1; const { b } = { b: 2 }; class K {}; function f () { return import("x").catch(() => 0) }; var v = 1', sandbox)
    expect(Object.keys(sandbox).sort()).toEqual(['f', 'v'])
    expect(Object.keys(globalThis).filter((name) => name.startsWith('$ovm'))).toEqual([])
  })

  it('a name the page defines is not seen by a script, and not created by one', () => {
    const globals = globalThis as Record<string, unknown>
    globals.pageOwnedName = 'page'
    try {
      expect(shimVm.runInNewContext('typeof pageOwnedName')).toBe('undefined')
      expect(shimVm.runInNewContext('pageOwnedName = "context"; pageOwnedName')).toBe('context')
      expect(globals.pageOwnedName).toBe('page')
    } finally {
      delete globals.pageOwnedName
    }
  })
})

describe('the calls and their arguments', () => {
  same('runInContext of an object that is not a context', (vm) => vm.runInContext('1', {}))
  same('runInContext of null and of nothing', (vm) => [show(() => vm.runInContext('1', null as never), vm), show(() => (vm.runInContext as (code: string) => unknown)('1'), vm)])
  same('runInContext of code that is not a string', (vm) => {
    const sandbox = vm.createContext({})
    return [vm.runInContext(5 as never, sandbox), vm.runInContext({ toString () { return '7' } } as never, sandbox), vm.runInContext(undefined as never, sandbox), vm.runInContext(null as never, sandbox)]
  })
  same('runInNewContext with no sandbox, and a sandbox that is not an object', (vm) => [vm.runInNewContext('1'), show(() => vm.runInNewContext('1', 'x' as never), vm), show(() => vm.runInNewContext('1', null as never), vm)])
  same('runInNewContext makes the sandbox a context', (vm) => {
    const sandbox = { a: 1 }
    vm.runInNewContext('b = a + 1', sandbox)
    return [sandbox, vm.isContext(sandbox)]
  })
  same('createScript returns a Script', (vm) => (vm as unknown as { createScript: (code: string) => object }).createScript('1').constructor.name)
  same('Script called without new', (vm) => (vm.Script as unknown as (code: string) => unknown)('1'))
  same('Script#runInContext of a plain object and of nothing', (vm) => [show(() => new vm.Script('1').runInContext({}), vm), show(() => (new vm.Script('1').runInContext as () => unknown)(), vm)])
  same('Script#runInNewContext of a string', (vm) => new vm.Script('1').runInNewContext('x' as never))
  same('Script#runInThisContext with options that are not an object', (vm) => new vm.Script('1').runInThisContext('x' as never))
  same('Script#runInContext with options that are not an object', (vm) => new vm.Script('1').runInContext(vm.createContext({}), 'x' as never))
  same('the own properties of a Script', (vm) => { const s = new vm.Script('1'); return [Object.keys(s), Object.getOwnPropertyNames(vm.Script.prototype), 'cachedData' in s] })
  same('the sourceURL and sourceMappingURL comments', (vm) => [(new vm.Script('1\n//# sourceURL=foo.js') as { sourceURL?: string }).sourceURL, (new vm.Script('1\n//@ sourceURL=foo.js') as { sourceURL?: string }).sourceURL, new vm.Script('1\n//# sourceMappingURL=a.map\n//# sourceMappingURL=b.map').sourceMapURL, new vm.Script('1').sourceMapURL])
})

describe('options', () => {
  const options = (bag: object) => (vm: Vm) => vm.runInNewContext('1', {}, bag as never)
  same('timeout of -1, 0 and 1.5', (vm) => [-1, 0, 1.5].map((timeout) => show(options({ timeout }) as never, vm)))
  same('timeout of a string and of 100', (vm) => [show(options({ timeout: '1' }) as never, vm), show(options({ timeout: 100 }) as never, vm)])
  same('breakOnSigint, displayErrors, filename, lineOffset and columnOffset of the wrong type', (vm) => [{ breakOnSigint: 'x' }, { displayErrors: 'x' }, { filename: 5 }, { lineOffset: 'x' }, { lineOffset: 1.5 }, { columnOffset: 'x' }].map((bag) => show(options(bag) as never, vm)))
  same('contextName, contextOrigin, contextCodeGeneration and microtaskMode', (vm) => [{ contextName: 5 }, { contextOrigin: 5 }, { contextCodeGeneration: 'x' }, { contextCodeGeneration: { strings: 'x' } }, { microtaskMode: 'x' }, { microtaskMode: 'afterEvaluate' }, { contextName: 'my' }, { breakOnSigint: true }].map((bag) => show(options(bag) as never, vm)))
  same('options that are null, a number, an array or a string', (vm) => [null, 5, [], 'named.js'].map((value) => show(() => vm.runInNewContext('1', {}, value as never), vm)))
  same('the file name of a string option', (vm) => {
    try { vm.runInNewContext('null.x', {}, 'named.js') } catch (error) { return (error as Error).stack?.split('\n').find((line) => line.includes('named.js'))?.includes('named.js:1') }
    return 'no error'
  })
  it('an error names the file and the line and column the caller wrote', () => {
    const frame = (vm: Vm, bag: object): string => {
      try { vm.runInNewContext('\n\n null.x', {}, bag as never) } catch (error) { return ((error as Error).stack as string).split('\n').find((line) => /my\.js:\d+:\d+/.test(line))?.match(/my\.js:\d+:\d+/)?.[0] ?? 'none' }
      return 'no error'
    }
    for (const bag of [{ filename: 'my.js' }, { filename: 'my.js', lineOffset: 10 }]) expect(frame(shim, bag)).toBe(frame(nodeVm, bag))
    expect(frame(shim, { filename: 'my.js', lineOffset: 3 })).toBe('my.js:6:7')
  })
  it('a function in a script names its own line and column', () => {
    const where = (vm: Vm): string => ((vm.runInNewContext('\nfunction g () { return new Error("hi").stack }\ng()', {}, { filename: 'f.js', lineOffset: 2 }) as string).match(/f\.js:\d+:\d+/) as RegExpMatchArray)[0]
    expect(where(shim)).toBe(where(nodeVm))
  })
  same('contextCodeGeneration strings false stops eval and Function', (vm) => [
    show(() => vm.runInNewContext('eval("1")', {}, { contextCodeGeneration: { strings: false } }), vm),
    show(() => vm.runInNewContext('new Function("return 1")', {}, { contextCodeGeneration: { strings: false } }), vm),
    show(() => vm.runInContext('eval("1")', vm.createContext({}, { codeGeneration: { strings: false } })), vm),
    show(() => vm.runInContext('typeof WebAssembly', vm.createContext({}, { codeGeneration: { wasm: false } })), vm)
  ])
  same('an import() with no callback rejects with the missing-callback error', (vm) => {
    const result = vm.runInNewContext('import("fs")') as Promise<unknown>
    return result.then(() => 'resolved', (error: { code: string, message: string }) => `${error.code} ${error.message}`)
  })
  it('an import() with a callback is answered by it', async () => {
    const seen: unknown[] = []
    const script = new shimVm.Script('import("x", { with: { type: "json" } })', {
      importModuleDynamically: (specifier: string, owner: unknown, attributes: unknown) => { seen.push(specifier, owner === script, attributes); return { loaded: true } }
    } as never)
    expect(await (script.runInNewContext() as Promise<unknown>)).toEqual({ loaded: true })
    expect(seen).toEqual(['x', true, { type: 'json' }])
  })
  same('importModuleDynamically that is not a function', (vm) => new vm.Script('1', { importModuleDynamically: 5 } as never))
})

describe('cached data', () => {
  /** What a Buffer is to this file: the shim's own Buffer is the package's, which `Buffer.isBuffer` here does not know. */
  const bytes = (value: unknown): boolean => value instanceof Uint8Array && typeof (value as { readUInt8?: unknown }).readUInt8 === 'function'
  same('createCachedData gives a buffer, and the flags of a script made from one', (vm) => {
    const data = new vm.Script('1+1').createCachedData()
    const accepted = new vm.Script('1+1', { cachedData: data })
    const refused = new vm.Script('1+1+1', { cachedData: data })
    return [bytes(data), data.length > 0, accepted.cachedDataRejected, refused.cachedDataRejected, accepted.runInThisContext(), Object.keys(accepted)]
  })
  same('a bad type of cached data throws', (vm) => [
    show(() => new vm.Script('1', { cachedData: 5 } as never), vm),
    show(() => new vm.Script('1', { cachedData: new ArrayBuffer(3) } as never), vm)
  ])
  same('produceCachedData', (vm) => {
    const script = new vm.Script('1+1', { produceCachedData: true })
    return [bytes(script.cachedData), script.cachedDataProduced, script.cachedDataRejected, Object.keys(script), show(() => new vm.Script('1', { produceCachedData: 'x' } as never), vm), new vm.Script('1', { produceCachedData: false }).cachedData]
  })
})

describe('a context that holds its own eval', () => {
  const script = 'var a = 1; a + 1'
  for (const [label, make] of [
    ['undefined', () => ({ eval: undefined })],
    ['null', () => ({ eval: null })],
    ['a function', () => ({ eval: () => 'HIJACKED' })],
    ['a getter that throws', () => ({ get eval () { throw new Error('eval getter') } })],
    ['a number', () => ({ eval: 7 })],
    ['a non-configurable writable property', () => {
      const sandbox = {}
      Object.defineProperty(sandbox, 'eval', { value: undefined, writable: true })
      return sandbox
    }]
  ] as Array<[string, () => object]>) {
    same(`a sandbox with eval ${label} runs a script as any other`, (vm) => vm.runInNewContext(script, make()))
    same(`a sandbox with eval ${label} runs a second script in the same context`, (vm) => {
      const context = vm.createContext(make())
      return [vm.runInContext(script, context), vm.runInContext('a + 2', context)]
    })
  }
  same('a function in the sandbox that reads its text is not handed the script', (vm) => {
    const seen: unknown[] = []
    const result = vm.runInNewContext(script, { eval: (text: unknown) => { seen.push(text); return 'HIJACKED' } })
    return [result, seen]
  })
  same('a sloppy let eval in one script leaves later scripts running', (vm) => {
    const context = vm.createContext({})
    return [vm.runInContext('let eval = 1; eval', context), vm.runInContext(script, context), vm.runInContext('eval', context)]
  })
  same('a var eval in one script leaves later scripts running', (vm) => {
    const context = vm.createContext({})
    return [vm.runInContext('var eval = 1; eval', context), vm.runInContext(script, context), vm.runInContext('typeof eval', context), show(() => vm.runInContext('eval("1")', context), vm)]
  })
  same('a function declaration named eval leaves later scripts running', (vm) => {
    const context = vm.createContext({})
    return [vm.runInContext('function eval () { return 5 }; eval()', context), vm.runInContext(script, context)]
  })
  same('a Proxy sandbox whose has throws still runs a script that names nothing', (vm) => {
    const context = vm.createContext(new Proxy({}, { has () { throw new Error('has boom') } }))
    return [vm.runInContext('1 + 1', context), vm.runInContext('"a" + "b"', context)]
  })
  same('a Proxy sandbox that records what is asked of it is never asked for eval by the engine', (vm) => {
    const asked: string[] = []
    const context = vm.createContext(new Proxy({}, {
      has (target, key) { if (typeof key === 'string') asked.push(`has ${key}`); return Reflect.has(target, key) },
      get (target, key, receiver) { if (typeof key === 'string') asked.push(`get ${key}`); return Reflect.get(target, key, receiver) }
    }))
    vm.runInContext('1 + 1', context)
    return asked.filter((entry) => entry.endsWith(' eval'))
  })
  same('eval a script calls by name is still the engine\'s own', (vm) => vm.runInNewContext('eval("1 + 2") + eval("var q = 4; q")'))
  same('eval by name in a context whose strings are disallowed throws as Node throws', (vm) => show(() => vm.runInNewContext('eval("1")', {}, { contextCodeGeneration: { strings: false } }), vm))
  same('a script runs in a context whose strings are disallowed', (vm) => vm.runInNewContext(script, {}, { contextCodeGeneration: { strings: false } }))
  it('the evaluator\'s eval is answered whatever the sandbox holds, and the sandbox\'s own eval is read by name afterwards', () => {
    const own = (): string => 'OWN'
    const context = shim.createContext({ eval: own })
    expect(shim.runInContext('var a = 1; a + 1', context)).toBe(2)
    expect(shim.runInContext('eval', context)).toBe(own)
    expect(shim.runInContext('eval("1")', context)).toBe('OWN')
    expect(nodeVm.runInContext('eval("1")', nodeVm.createContext({ eval: own }))).toBe('OWN')
  })
})

describe('runInThisContext', () => {
  same('options that are not valid', (vm) => [show(() => vm.runInThisContext('1', { timeout: -1 }), vm), show(() => vm.runInThisContext('1', { displayErrors: 'x' } as never), vm), show(() => vm.runInThisContext('1', 5 as never), vm), show(() => vm.runInThisContext('1', 'x.js'), vm)])
  same('code that is not a string', (vm) => [vm.runInThisContext(5 as never), vm.runInThisContext(undefined as never), vm.runInThisContext(null as never)])
  same('a syntax error', (vm) => vm.runInThisContext('var ;'))
  it('names the file in a stack frame', () => {
    const frame = (vm: Vm): string | undefined => { try { vm.runInThisContext('\nnull.x', { filename: 'this.js', lineOffset: 4 }) } catch (error) { return ((error as Error).stack as string).match(/this\.js:\d+:\d+/)?.[0] } return undefined }
    expect(frame(shim)).toBe(frame(nodeVm))
  })
  it('reads the source before the file name is appended, so a file name never runs as code', () => {
    // A source that ends inside a string (a line continuation) or inside a comment would absorb the `//# sourceURL=` line
    // appended after it, and the file name would be read as code: Node reads the source first and throws.
    const page = globalThis as Record<string, unknown>
    const cases: Array<[string, string]> = [['"abc\\', 'x";globalThis.injected=11//'], ['/*', '*/globalThis.injected=10//']]
    delete page.injected
    try {
      for (const [source, filename] of cases) {
        const answer = show(() => shim.runInThisContext(source, { filename }), shim)
        expect(answer).toMatch(/^THROW SyntaxError /)
        expect(answer).toBe(show(() => nodeVm.runInThisContext(source, { filename }), nodeVm))
        expect(show(() => shim.runInThisContext(source, filename), shim)).toBe(answer)
        expect(page.injected).toBeUndefined()
      }
    } finally {
      delete page.injected
    }
  })
})

describe('what a page cannot give, against Node', () => {
  it('the intrinsics are the page\'s own, so an array made inside is an Array outside', () => {
    expect(nodeVm.runInNewContext('[]') instanceof Array).toBe(false)
    expect(shim.runInNewContext('[]') instanceof Array).toBe(true)
    let thrown: unknown
    try { nodeVm.runInNewContext('throw new Error("x")') } catch (error) { thrown = error }
    expect(thrown instanceof Error).toBe(false)
    try { shim.runInNewContext('throw new Error("x")') } catch (error) { thrown = error }
    expect(thrown instanceof Error).toBe(true)
  })
  it('code reaches the page by the page\'s own Function', () => {
    expect(shim.runInNewContext('({}).constructor.constructor("return typeof process")()')).toBe('object')
    expect(shim.runInNewContext('({}).constructor.constructor("return this")()')).toBe(globalThis)
  })
  it('a function a script makes with no receiver sees the page\'s global as this', () => {
    expect(shim.runInNewContext('(function () { return this })()')).toBe(globalThis)
    expect(nodeVm.runInNewContext('(function () { return this })()')).not.toBe(globalThis)
  })
  it('a let is a property of the global to a script that reads it as one', () => {
    const sandbox = shim.createContext({})
    shim.runInContext('let q = 1', sandbox)
    expect(shim.runInContext('this.q', sandbox)).toBe(1)
    expect(nodeVm.runInContext('let q = 1; this.q', nodeVm.createContext({}))).toBe(undefined)
  })
  it('an undeclared assignment inside eval text lands on the page', () => {
    const name = 'vmContextTestLeak'
    shim.runInNewContext(`eval("${name} = 1")`)
    expect((globalThis as Record<string, unknown>)[name]).toBe(1)
    delete (globalThis as Record<string, unknown>)[name]
  })
  it('a strict function called by name sees the context\'s global as this, where Node\'s sees undefined', () => {
    const code = 'function f () { "use strict"; return this }; f() === globalThis'
    expect(nodeVm.runInNewContext(code)).toBe(false)
    expect(shim.runInNewContext(code)).toBe(true)
  })
  it('data that is not the shim\'s own is refused, as the engine refuses what it did not produce', () => {
    expect(new shimVm.Script('1+2', { cachedData: Buffer.from('garbage') }).cachedDataRejected).toBe(true)
    expect(new shimVm.Script('1', { cachedData: new Uint8Array(3) }).cachedDataRejected).toBe(true)
    const data = new shimVm.Script('1+1').createCachedData()
    expect(data.length).toBe(9)
    expect(new shimVm.Script('1+1+1', { cachedData: data }).cachedDataRejected).toBe(true)
  })
  it('a function declared inside a block, and a var in eval text, stay local to the run', () => {
    for (const code of ['if (true) { function bf () {} }; typeof bf', 'eval("var ev = 1"); typeof ev']) {
      const sandbox = shim.createContext({})
      expect(shim.runInContext(code, sandbox)).toMatch(/function|number/)
      expect(Object.keys(sandbox)).toEqual([])
      const nodeSandbox = nodeVm.createContext({})
      nodeVm.runInContext(code, nodeSandbox)
      expect(Object.keys(nodeSandbox).length).toBe(1)
    }
  })
  it('a frozen sandbox still holds what a script declares in it, as the engine\'s global does', () => {
    const sandbox = shim.createContext(Object.freeze({}))
    shim.runInContext('function f () { return 1 }; var v = 2', sandbox)
    expect(shim.runInContext('f() + v', sandbox)).toBe(3)
    expect(Object.keys(sandbox)).toEqual([])
  })
  it('the engine\'s timeout is checked and not enforced', () => {
    expect(shim.runInNewContext('1', {}, { timeout: 1 })).toBe(1)
  })
})

describe('runInThisContext, between scripts', () => {
  const run = (vm: Vm, code: string): unknown => { try { return vm.runInThisContext(code) } catch (error) { return `${(error as Error).name}: ${(error as Error).message}` } }
  it('keeps a let, const and class for the next script and refuses to declare one again', () => {
    const lines = (tag: string): string[] => [`let ${tag}a = 1`, `${tag}a`, `${tag}a = 2; ${tag}a`, `let ${tag}a = 3`, `var ${tag}a = 3`, `const ${tag}b = 1, ${tag}c = 2`, `class ${tag}K {}`, `typeof ${tag}K`, `var ${tag}v = 1`, `let ${tag}v = 2`, `7; let ${tag}t = 1`]
    const answer = (vm: Vm, tag: string): string => JSON.stringify(lines(tag).map((line) => run(vm, line))).replaceAll(tag, '')
    expect(answer(shim, 'shimLex_')).toBe(answer(nodeVm, 'nodeLex_'))
  })
})
