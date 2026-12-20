// `vm.compileFunction`, against Node's own `vm`: every case runs the same function on the local `node:vm` and on the
// shim's and the two answers must read alike; what a page cannot do as Node does is asserted one case at a time at the end.
// A parameter that is not a plain identifier (`'a b'`, `'a=1'`) aborts Node 24.11.1, so no case compares one.

import nodeVm from 'node:vm'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import * as shimVm from '../vm.js'

type Vm = typeof nodeVm

/** What a case produced, as one string: its value, or the error it threw with its class, code and message. */
function show (fn: (vm: Vm) => unknown, vm: Vm): string {
  try {
    const value = fn(vm)
    return typeof value === 'string' ? value : inspect(value, { depth: 3 })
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

/** `vm.compileFunction` called with arguments the declarations do not allow. */
const compile = (vm: Vm, ...args: unknown[]): ((...rest: unknown[]) => unknown) => (vm.compileFunction as (...rest: unknown[]) => (...rest: unknown[]) => unknown)(...args)

afterEach(() => {
  for (const name of ['pg', 'zz', 'qq', 'gx']) delete (globalThis as Record<string, unknown>)[name]
})

describe('compileFunction arguments', () => {
  same('no arguments', (vm) => compile(vm))
  same('a number, null, an object and a String for code', (vm) => [1, null, {}, new String('return 1')].map((code) => show(() => compile(vm, code), vm)))
  same('params that is not an array', (vm) => [1, null, 'a', {}].map((params) => show(() => compile(vm, '', params), vm)))
  same('params with a member that is not a string', (vm) => [[1], ['a', 1], new Array(2), [undefined]].map((params) => show(() => compile(vm, '', params), vm)))
  same('params undefined, empty, and from another realm or a subclass', (vm) => {
    class Params extends Array {}
    const subclass = new Params()
    subclass.push('a')
    return [undefined, [], vm.runInNewContext('["a"]'), subclass].map((params) => compile(vm, 'return typeof a', params)())
  })
  same('options that is not an object', (vm) => [1, null, 'x', [], () => 1].map((options) => show(() => compile(vm, '', [], options), vm)))
  same('options undefined and frozen', (vm) => [undefined, Object.freeze({})].map((options) => compile(vm, 'return 1', [], options)()))
  same('filename that is not a string', (vm) => [1, null].map((filename) => show(() => compile(vm, '', [], { filename }), vm)))
  same('lineOffset and columnOffset that are not integers', (vm) => (['lineOffset', 'columnOffset'] as const).map((key) => (['1', 1.5, NaN, null, 2 ** 31] as unknown[]).map((value) => show(() => compile(vm, '', [], { [key]: value }), vm))))
  same('negative offsets are accepted', (vm) => [-5, -2147483648].map((offset) => typeof compile(vm, '', [], { lineOffset: offset, columnOffset: offset })))
  same('cachedData that is not a buffer', (vm) => [{}, 'x', null, new ArrayBuffer(4)].map((cachedData) => show(() => compile(vm, '', [], { cachedData }), vm)))
  same('produceCachedData that is not a boolean', (vm) => ['x', 1, null].map((produceCachedData) => show(() => compile(vm, '', [], { produceCachedData }), vm)))
  same('parsingContext that is not a context', (vm) => [{}, null, 1, 'ab', globalThis, () => 1].map((parsingContext) => show(() => compile(vm, '', [], { parsingContext }), vm)))
  same('parsingContext undefined is none', (vm) => compile(vm, 'return 1', [], { parsingContext: undefined })())
  same('contextExtensions that is not an array', (vm) => [1, {}, null, { 0: {}, length: 1 }].map((contextExtensions) => show(() => compile(vm, '', [], { contextExtensions }), vm)))
  same('a contextExtensions member that is not an object', (vm) => [[1], [[]], [() => 1], [{}, 1], ['ab']].map((contextExtensions) => show(() => compile(vm, '', [], { contextExtensions }), vm)))
  same('contextExtensions undefined and empty are none', (vm) => [undefined, []].map((contextExtensions) => compile(vm, 'return 1', [], { contextExtensions })()))
  same('importModuleDynamically that is not a function', (vm) => show(() => compile(vm, '', [], { importModuleDynamically: 1 }), vm))
  same('the main-context loader is accepted', (vm) => typeof compile(vm, '', [], { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }))
  same('the code is checked before the parameters, and the options in Node\'s order', (vm) => [
    show(() => compile(vm, 1, 1), vm),
    show(() => compile(vm, '', [], { filename: 1, lineOffset: '1' }), vm),
    show(() => compile(vm, '', [], { columnOffset: 'x', lineOffset: 'y' }), vm),
    show(() => compile(vm, '', [], { lineOffset: 'y', cachedData: 1 }), vm),
    show(() => compile(vm, '', [], { produceCachedData: 1, parsingContext: {} }), vm),
    show(() => compile(vm, '', [], { parsingContext: {}, contextExtensions: 1 }), vm),
    show(() => compile(vm, '', [], { contextExtensions: [1], importModuleDynamically: 1 }), vm)
  ])
  it('is a function of two declared parameters with Node\'s name', () => {
    expect([shim.compileFunction.length, shim.compileFunction.name]).toEqual([nodeVm.compileFunction.length, nodeVm.compileFunction.name])
  })
})

describe('compileFunction syntax errors', () => {
  for (const code of ['return ]', '}', 'await 1', 'yield 1', '"use strict"; with ({}) {}', 'let a; let a']) {
    same(`the code ${JSON.stringify(code)}`, (vm) => compile(vm, code))
  }
  it('is a SyntaxError of the page\'s realm', () => {
    expect(() => shim.compileFunction('return ]')).toThrow(SyntaxError)
  })
  it('does not let a body close the function and run text outside it', () => {
    ;(globalThis as Record<string, unknown>).escaped = 0
    try {
      const body = '}); globalThis.escaped = 1; (function () {'
      expect(() => shim.compileFunction(body)).toThrow(SyntaxError)
      expect(() => nodeVm.compileFunction(body)).toThrow(SyntaxError)
      expect(() => shim.compileFunction('return 1', ['a) { globalThis.escaped = 2 } function g(b'])).toThrow(SyntaxError)
      expect(() => shim.compileFunction('return 1', ['a', 'b) { globalThis.escaped = 3 } (function (c'])).toThrow(SyntaxError)
      expect(() => shim.compileFunction(body, [], { contextExtensions: [{}] })).toThrow(SyntaxError)
      expect(() => shim.compileFunction(body, [], { parsingContext: shim.createContext({}) })).toThrow(SyntaxError)
      expect((globalThis as Record<string, unknown>).escaped).toBe(0)
    } finally {
      delete (globalThis as Record<string, unknown>).escaped
    }
  })
  it('does not let a parameter that ends in a line comment turn the body into the rest of the parameter list', () => {
    // `new Function` writes `\n) {` after the parameters, so a parameter ending in `//` is harmless there; compileFunction
    // wrote `) {` on the parameters' own line, and the comment swallowed it. Node 24.11.1 aborts on such a parameter.
    const page = globalThis as Record<string, unknown>
    const plain = '/"/; ") {}), globalThis.injected = 1, (function () {//"'
    const layered = '/"/; ") {}, globalThis.injected = 1, function () {//"'
    delete page.injected
    try {
      for (const parameter of ['a = 0 //', 'a = 0 <!--', 'a = 0\n-->']) {
        const sandbox = shim.createContext({}) as Record<string, unknown>
        expect(() => shim.compileFunction(plain, [parameter]), JSON.stringify(parameter)).toThrow(SyntaxError)
        expect(() => shim.compileFunction(plain, [parameter], { parsingContext: sandbox }), JSON.stringify(parameter)).toThrow(SyntaxError)
        expect(() => shim.compileFunction(layered, [parameter], { contextExtensions: [{}] }), JSON.stringify(parameter)).toThrow(SyntaxError)
        expect(sandbox.injected).toBeUndefined()
      }
      expect(page.injected).toBeUndefined()
    } finally {
      delete page.injected
    }
  })
})

describe('the function compileFunction returns', () => {
  same('is anonymous, takes the parameters it names, and its toString is the header and the body', (vm) => {
    const f = compile(vm, 'return a + b', ['a', 'b'])
    return [f.name, f.length, f.toString(), f(1, 2)]
  })
  same('with no parameters', (vm) => {
    const f = compile(vm, 'return 1')
    return [f.name, f.length, f.toString(), f()]
  })
  same('with a body of several lines', (vm) => compile(vm, 'var x = 1\nreturn x\n').toString())
  same('has the own properties of a sloppy function, and a prototype', (vm) => {
    const f = compile(vm, 'return 1')
    return [
      Object.getOwnPropertyNames(f),
      Object.getOwnPropertyDescriptor(f, 'prototype'),
      Object.getOwnPropertyDescriptor(f, 'name'),
      Object.getOwnPropertyDescriptor(f, 'length'),
      Object.getPrototypeOf(f) === Function.prototype,
      f.constructor === Function
    ]
  })
  same('is a constructor, with new.target and arguments as any function has', (vm) => {
    const make = compile(vm, 'this.x = arguments.length; this.t = typeof new.target')
    const instance = new (make as unknown as new (...args: unknown[]) => { x: number, t: string })(1, 2, 3)
    return [instance.x, instance.t, compile(vm, 'return typeof new.target')()]
  })
  same('can return from the top, and be async', async (vm) => [compile(vm, 'return 5')(), await compile(vm, 'return (async () => 1)()')()])
  same('makes a free name the page\'s own global, and an assignment to one a global', (vm) => {
    ;(globalThis as Record<string, unknown>).pg = 5
    compile(vm, 'zz = 1')()
    const seen = [compile(vm, 'return typeof pg')(), typeof (globalThis as Record<string, unknown>).zz]
    delete (globalThis as Record<string, unknown>).zz
    return seen
  })
  same('keeps a var local, and a strict assignment to a free name a ReferenceError', (vm) => {
    const value = compile(vm, 'var qq = 1; return qq')()
    return [value, typeof (globalThis as Record<string, unknown>).qq, show(() => compile(vm, '"use strict"; qq = 1')(), vm)]
  })
  same('has the page\'s global as this in a sloppy body, and nothing in a strict one', (vm) => [
    compile(vm, 'return this === globalThis')(),
    compile(vm, 'return this === globalThis').call(null),
    compile(vm, 'return this === globalThis').call(undefined),
    compile(vm, '"use strict"; return this')(),
    compile(vm, '"use strict"; return this').call(7),
    compile(vm, 'return typeof this').call(7),
    compile(vm, 'return (() => this === globalThis)()')()
  ])
  same('can use eval and the Function constructor', (vm) => [compile(vm, 'return eval("1 + 1")')(), compile(vm, 'return new Function("return 3")()')()])
  same('is called with the receiver it is called on', (vm) => {
    const f = compile(vm, 'return this')
    const object = { f }
    return [object.f() === object, f.call(undefined) === globalThis]
  })
})

describe('compileFunction and contextExtensions', () => {
  same('puts an extension\'s names in scope', (vm) => compile(vm, 'return x', [], { contextExtensions: [{ x: 1 }] })())
  same('makes the last extension the innermost', (vm) => compile(vm, 'return x', [], { contextExtensions: [{ x: 1 }, { x: 2 }] })())
  same('lets a parameter shadow an extension, and an extension shadow a global', (vm) => {
    ;(globalThis as Record<string, unknown>).gx = 'page'
    return [
      compile(vm, 'return x', ['x'], { contextExtensions: [{ x: 1 }] })(9),
      compile(vm, 'return gx', [], { contextExtensions: [{ gx: 'ext' }] })(),
      compile(vm, 'return [a, b]', ['a'], { contextExtensions: [{ a: 1, b: 2 }] })('p')
    ]
  })
  same('writes through to the extension, and keeps a var in the function', (vm) => {
    const written = { x: 1 }
    const declared = { x: 1 }
    return [compile(vm, 'x = 2; return x', [], { contextExtensions: [written] })(), written.x, compile(vm, 'var x = 5; return x', [], { contextExtensions: [declared] })(), declared.x]
  })
  same('reads an inherited name, a getter each time it is read, and a class instance', (vm) => {
    let reads = 0
    class Holder { x = 1; get y (): number { return 2 } }
    return [
      compile(vm, 'return inherited', [], { contextExtensions: [Object.create({ inherited: 7 })] })(),
      compile(vm, 'return x + x', [], { contextExtensions: [{ get x () { reads++; return 4 } }] })(),
      reads,
      compile(vm, 'return x + y', [], { contextExtensions: [new Holder()] })()
    ]
  })
  same('honours Symbol.unscopables', (vm) => {
    ;(globalThis as Record<string, unknown>).gx = 'page'
    return compile(vm, 'return gx', [], { contextExtensions: [{ gx: 'ext', [Symbol.unscopables]: { gx: true } }] })()
  })
  same('refuses a write to a frozen extension in strict code, with the engine\'s message', (vm) => show(() => compile(vm, '"use strict"; x = 2', [], { contextExtensions: [Object.freeze({ x: 1 })] })(), vm))
  same('keeps arguments the function\'s own, and this the global', (vm) => [
    compile(vm, 'return typeof arguments', [], { contextExtensions: [{ arguments: 1 }] })(),
    compile(vm, 'return this === globalThis', [], { contextExtensions: [{ x: 1 }] })()
  ])
  same('takes a null-prototype object, one object twice, and a context as an extension', (vm) => {
    const bare = Object.create(null) as Record<string, number>
    bare.x = 3
    const twice = { x: 3 }
    return [
      compile(vm, 'return x', [], { contextExtensions: [bare] })(),
      compile(vm, 'return x', [], { contextExtensions: [twice, twice] })(),
      compile(vm, 'return x', [], { contextExtensions: [vm.createContext({ x: 3 })] })(),
      show(() => compile(vm, 'return x', [], { contextExtensions: [new Map([[1, 2]])] })(), vm),
      compile(vm, 'return typeof nope', [], { contextExtensions: [{}] })()
    ]
  })
  same('reads as the function does without them', (vm) => compile(vm, 'return x', [], { contextExtensions: [{ x: 1 }] }).toString())
})

describe('compileFunction and parsingContext', () => {
  same('reads and writes the context\'s globals', (vm) => {
    const context = vm.createContext({ k: 7, n: 0 })
    const read = compile(vm, 'return k', [], { parsingContext: context })
    const count = compile(vm, 'n++; return n', [], { parsingContext: context })
    return [read(), count(), count(), (context as { n: number }).n]
  })
  same('sees the context\'s global as this, a strict body none, and not the page\'s names', (vm) => {
    ;(globalThis as Record<string, unknown>).pg = 5
    const context = vm.createContext({ k: 7 })
    const options = { parsingContext: context }
    return [
      compile(vm, 'return typeof k + typeof this.k + (this === globalThis)', [], options)(),
      compile(vm, '"use strict"; return this', [], options)(),
      compile(vm, 'return typeof pg + typeof process + typeof Array', [], options)(),
      compile(vm, 'return (() => this.k)()', [], options)(),
      compile(vm, 'return globalThis === this', [], options)(),
      compile(vm, 'return typeof this', [], options).call(7)
    ]
  })
  same('gives the sandbox a global the body assigns, and not the page', (vm) => {
    const context = vm.createContext({})
    compile(vm, 'zz = 5; var vv = 6', [], { parsingContext: context })()
    return [(context as { zz?: number }).zz, (context as { vv?: number }).vv, typeof (globalThis as Record<string, unknown>).zz]
  })
  same('puts the extensions between the context and the parameters', (vm) => {
    const context = vm.createContext({ x: 'ctx', y: 'ctx' })
    return [
      compile(vm, 'return [x, y]', [], { parsingContext: context, contextExtensions: [{ x: 'ext' }] })(),
      compile(vm, 'return x', [], { parsingContext: context, contextExtensions: [{ x: 'a' }, { x: 'b' }] })(),
      compile(vm, 'return a', ['a'], { parsingContext: vm.createContext({ a: 'ctx' }) })('p')
    ]
  })
  same('sends an assignment to the extension, the context or a new global of the context', (vm) => {
    const context = vm.createContext({ x: 1 })
    const extension = { y: 2 }
    compile(vm, 'x = 10; y = 20; z = 30', [], { parsingContext: context, contextExtensions: [extension] })()
    return [(context as { x: number }).x, extension.y, (context as { z?: number }).z, typeof (globalThis as Record<string, unknown>).z]
  })
  same('keeps this the context\'s global with extensions', (vm) => compile(vm, 'return [typeof this.x, typeof this.y]', [], { parsingContext: vm.createContext({ x: 1 }), contextExtensions: [{ y: 2 }] })())
  same('makes Function inside it see the context', (vm) => {
    const options = { parsingContext: vm.createContext({ k: 1 }) }
    return [compile(vm, 'return new Function("return typeof k")()', [], options)(), compile(vm, 'return new Function("return this")() === globalThis', [], options)()]
  })
  same('takes a frozen sandbox and writes no var to it', (vm) => {
    const context = vm.createContext(Object.freeze({ k: 1 }))
    return [compile(vm, 'var q = 3; return k', [], { parsingContext: context })(), typeof (context as { q?: number }).q]
  })
  same('takes a context made with DONT_CONTEXTIFY', (vm) => compile(vm, 'return typeof Array + typeof process', [], { parsingContext: vm.createContext(vm.constants.DONT_CONTEXTIFY as never) })())
  same('stops eval where the context forbids code from strings', (vm) => show(() => compile(vm, 'return eval("1")', [], { parsingContext: vm.createContext({}, { codeGeneration: { strings: false } }) })(), vm))
  same('reads as it does without a context when it does not use this', (vm) => {
    const f = compile(vm, 'return k', ['a'], { parsingContext: vm.createContext({ k: 1 }) })
    return [f.toString(), f.name, f.length]
  })
  same('raises a syntax error as it does without one', (vm) => compile(vm, 'return ]', [], { parsingContext: vm.createContext({}) }))
})

describe('compileFunction and the engine\'s positions', () => {
  /** The message and top frame of an error the function throws; a frame the engine labels `eval` (as it does a function made from text) is read as Node's, a bare location. */
  const frames = (vm: Vm, code: string, options: object): string[] => {
    try {
      compile(vm, code, [], options)()
    } catch (error) {
      return (error as Error).stack?.split('\n').slice(0, 2).map((line) => line.replace(/^(\s+at )eval \((.*)\)$/, '$1$2')) ?? []
    }
    return []
  }
  same('names the file in a frame, and counts from lineOffset 1 on as Node does', (vm) => [
    frames(vm, '  throw new Error("x")', { filename: 'e.js', lineOffset: 3, columnOffset: 4 }),
    frames(vm, 'throw new Error("x")', { filename: 'my.js', lineOffset: 10 }),
    frames(vm, '\n\n\nthrow new Error("x")', { filename: 'my.js', lineOffset: 1 })
  ])
  it('lets the code\'s own sourceURL name the file over the filename option, as Node does when it runs on its own', () => {
    // Read from `node` run on its own: a test runner's worker names the file the option gives.
    expect(frames(shim, 'throw new Error("x")\n//# sourceURL=viaurl.js', { filename: 'opt.js', lineOffset: 1 })).toEqual(['Error: x', '    at viaurl.js:2:7'])
  })
  same('keeps the filename with extensions', (vm) => frames(vm, 'throw new Error("x")', { filename: 'e.js', lineOffset: 2, contextExtensions: [{}] }))
  same('keeps the filename in a context', (vm) => frames(vm, 'throw new Error("x")', { filename: 'c.js', lineOffset: 2, parsingContext: vm.createContext({}) }))
  same('puts a column offset on the code\'s first line only', (vm) => [
    frames(vm, 'throw new Error("x")', { filename: 'my.js', lineOffset: 1, columnOffset: 5 }),
    frames(vm, '1\nthrow new Error("x")', { filename: 'my.js', lineOffset: 1, columnOffset: 5 })
  ])
})

describe('compileFunction and cached data', () => {
  /** What a function that asked for cached data carries, with the data itself reduced to whether it is bytes. */
  const carried = (f: Record<string, unknown>): unknown => ({
    keys: Object.keys(f),
    produced: f.cachedDataProduced,
    rejected: f.cachedDataRejected,
    bytes: f.cachedData instanceof Uint8Array && f.cachedData.byteLength > 0
  })
  same('carries nothing unless it is asked', (vm) => [Object.keys(compile(vm, 'return 1')), Object.keys(compile(vm, 'return 1', [], { produceCachedData: false }))])
  same('produces data, in the order Node sets the properties', (vm) => carried(compile(vm, 'return 1', [], { produceCachedData: true }) as unknown as Record<string, unknown>))
  it('rejects data that is junk, empty or made for another length, and takes the data it produced, as Node does outside a test runner', () => {
    // Read from Node run on its own (a test runner's worker accepts any data), where junk, an empty buffer, a Float64Array
    // and a DataView are rejected, the data a call produced is taken for a source of its own length and any file name, and
    // refused for a source of another length.
    const produced = shim.compileFunction('return 1', [], { produceCachedData: true }) as unknown as { cachedData: Uint8Array }
    const rejected = (code: string, cachedData: ArrayBufferView, params: string[] = [], filename = ''): boolean | undefined =>
      (shim.compileFunction(code, params, { cachedData: cachedData as never, filename }) as unknown as { cachedDataRejected?: boolean }).cachedDataRejected
    expect([Buffer.from('junk'), Buffer.alloc(0), new Float64Array(1), new DataView(new ArrayBuffer(4))].map((data) => rejected('return 1', data))).toEqual([true, true, true, true])
    expect(rejected('return 1', produced.cachedData)).toBe(false)
    expect(rejected('return 1', produced.cachedData, ['a'], 'other.js')).toBe(false)
    expect(rejected('return 12345', produced.cachedData)).toBe(true)
  })
  same('produces and reads data at once', (vm) => {
    const produced = compile(vm, 'return 1', [], { produceCachedData: true }) as unknown as { cachedData: Uint8Array }
    return carried(compile(vm, 'return 1', [], { cachedData: produced.cachedData, produceCachedData: true }) as unknown as Record<string, unknown>)
  })
  same('carries it with extensions and in a context', (vm) => [
    carried(compile(vm, 'return x', [], { produceCachedData: true, contextExtensions: [{ x: 1 }] }) as unknown as Record<string, unknown>),
    carried(compile(vm, 'return 1', [], { produceCachedData: true, parsingContext: vm.createContext({}) }) as unknown as Record<string, unknown>)
  ])
})

describe('what compileFunction cannot do as Node does', () => {
  it('counts a stack frame one line more than Node when lineOffset is 0, the one place the header shows', () => {
    const frame = (vm: Vm): string => {
      try {
        compile(vm, 'throw new Error("x")', [], { filename: 'my.js' })()
      } catch (error) {
        return (error as Error).stack?.split('\n')[1]?.trim() ?? ''
      }
      return ''
    }
    expect(frame(nodeVm)).toBe('at my.js:1:7')
    expect(frame(shim)).toBe('at eval (my.js:2:7)')
  })

  it('names a frame of the function `eval`, as the engine names a function made from text', () => {
    const frame = (vm: Vm): string => {
      try {
        compile(vm, 'throw new Error("x")', [], { filename: 'my.js', lineOffset: 1 })()
      } catch (error) {
        return (error as Error).stack?.split('\n')[1]?.trim() ?? ''
      }
      return ''
    }
    expect(frame(nodeVm)).toBe('at my.js:2:7')
    expect(frame(shim)).toBe('at eval (my.js:2:7)')
  })

  it('puts a column offset in the text of the function', () => {
    expect(compile(nodeVm, 'return 1', [], { columnOffset: 3 }).toString()).toBe('function () {\nreturn 1\n}')
    expect(compile(shim, 'return 1', [], { columnOffset: 3 }).toString()).toBe('function () {\n   return 1\n}')
  })

  it('reads as native code in a context when the body uses this, for it is called through a proxy; one that does not is plain', () => {
    const context = shim.createContext({ k: 1 })
    expect(compile(nodeVm, 'return this', [], { parsingContext: nodeVm.createContext({}) }).toString()).toBe('function () {\nreturn this\n}')
    expect(compile(shim, 'return this', [], { parsingContext: context }).toString()).toBe('function () { [native code] }')
    expect(compile(shim, '"use strict"; return this', [], { parsingContext: context }).toString()).toBe('function () {\n"use strict"; return this\n}')
    expect(compile(shim, 'return k', [], { parsingContext: context }).toString()).toBe('function () {\nreturn k\n}')
  })

  it('gives a function nested in one made in a context the page\'s global as this when it is called with no receiver', () => {
    const code = 'return (function () { return typeof this.k })()'
    expect(compile(nodeVm, code, [], { parsingContext: nodeVm.createContext({ k: 1 }) })()).toBe('number')
    expect(compile(shim, code, [], { parsingContext: shim.createContext({ k: 1 }) })()).toBe('undefined')
  })

  it('stops at a body that closes the function with the engine\'s token for the text it reads, and at duplicate parameters Node lets through', () => {
    expect(() => nodeVm.compileFunction('} function g() {')).toThrow('Unexpected token \'}\'')
    expect(() => shim.compileFunction('} function g() {')).toThrow('Unexpected token \'function\'')
    expect(nodeVm.compileFunction('"use strict"', ['a', 'a']).length).toBe(2)
    expect(() => shim.compileFunction('"use strict"', ['a', 'a'])).toThrow(SyntaxError)
  })

  it('shares the page\'s intrinsics with a function made in a context', () => {
    expect(compile(nodeVm, 'return []', [], { parsingContext: nodeVm.createContext({}) })() instanceof Array).toBe(false)
    expect(compile(shim, 'return []', [], { parsingContext: shim.createContext({}) })() instanceof Array).toBe(true)
  })

  it('refuses a parameter that is not a plain identifier with a SyntaxError, where Node 24.11.1 aborts the process', () => {
    const sandbox = shim.createContext({})
    for (const param of ['a b', '1a', 'b = 2', '...rest', 'a,b', '', ' a', 'a ', '{ a }', '[a]', 'a.b', 'a-b', 'a\\u0062', 'a = 0 //', 'a\n-->', 'a /* x */']) {
      const label = JSON.stringify(param)
      expect(() => shim.compileFunction('return 1', [param]), label).toThrow(SyntaxError)
      expect(() => shim.compileFunction('return 1', ['ok', param], { parsingContext: sandbox }), label).toThrow(SyntaxError)
      expect(() => shim.compileFunction('return 1', [param], { contextExtensions: [{}] }), label).toThrow(SyntaxError)
    }
    expect(() => shim.compileFunction('return 1', ['a b'])).toThrow('Invalid parameter name "a b"')
  })

  it('takes the identifiers Node takes, letters outside ASCII among them', () => {
    for (const param of ['a', '_', '$', 'a1', '\u00e4', '\u03c0', '$_\u00e4', 'a\u200d']) {
      const label = JSON.stringify(param)
      expect(shim.compileFunction('return 1', [param]).toString(), label).toBe(nodeVm.compileFunction('return 1', [param]).toString())
    }
    expect(shim.compileFunction('return \u00e4 + \u03c0', ['\u00e4', '\u03c0'])(1, 2)).toBe(3)
  })

  it('refuses a null among the extensions, where Node passes it on and aborts the process', () => {
    expect(() => shim.compileFunction('', [], { contextExtensions: [null as never] })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: expect.stringContaining('contextExtensions[0]') }))
  })

  it('calls an importModuleDynamically callback for a function made in a context, with the function', async () => {
    const seen: unknown[] = []
    const f = shim.compileFunction('return import("x")', [], {
      parsingContext: shim.createContext({}),
      importModuleDynamically: (specifier: string, referrer: unknown) => { seen.push(specifier, referrer); return { loaded: specifier } as never }
    })
    expect(await f()).toEqual({ loaded: 'x' })
    expect(seen).toEqual(['x', f])
  })

  it('rejects an import() in a function made in a context that has no callback, as Node does', async () => {
    const f = shim.compileFunction('return import("x")', [], { parsingContext: shim.createContext({}) })
    await expect(f()).rejects.toMatchObject({ code: 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING' })
  })

  it('leaves an import() in a function with no context to the page, and never calls the callback', async () => {
    let called = false
    const f = shim.compileFunction('return import("node:path")', [], { importModuleDynamically: () => { called = true; return {} as never } })
    await Promise.resolve(f()).catch(() => undefined)
    expect(called).toBe(false)
  })
})
