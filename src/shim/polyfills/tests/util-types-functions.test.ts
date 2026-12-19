// `util/types.isAsyncFunction`, `isGeneratorFunction`, `isNativeError`, `isCryptoKey` and `isFloat16Array`, each read against
// Node 24.11.1's own over the values that can tell them apart: every form a function's source can start with, errors of every
// origin, keys of the platform, typed arrays. Where the shim differs from Node the case is named here and in the table's row.

import { webcrypto } from 'node:crypto'
import { createSecretKey } from 'node:crypto'
import { types as nodeTypes } from 'node:util'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kindOfSource } from '../util-function-kind.js'
import types from '../util-types.js'

type Check = (value: unknown) => boolean
const shim = types as unknown as Record<string, Check>
const real = nodeTypes as unknown as Record<string, Check>
/** A value made from source text, so that the text is what the test wrote: the test files are rewritten by the transform. */
const evaluate = (source: string): unknown => (0, eval)(source)

/** The names of the cases the two answer differently for. */
function differing (name: string, cases: Record<string, unknown>): string[] {
  return Object.entries(cases).filter(([, value]) => shim[name]?.(value) !== real[name]?.(value)).map(([label]) => label)
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...args: string[]) => unknown
const GeneratorFunction = Object.getPrototypeOf(function * () {}).constructor as new (...args: string[]) => unknown
const AsyncGeneratorFunction = Object.getPrototypeOf(async function * () {}).constructor as new (...args: string[]) => unknown

describe('isAsyncFunction and isGeneratorFunction', () => {
  class Methods { static async sa (): Promise<void> {} async m (): Promise<void> {} * g (): Generator<number> { yield 1 } async * ag (): AsyncGenerator<number> { yield 1 } async async (): Promise<void> {} async ['async function'] (): Promise<void> {} ['async function 2'] (): void {} }
  const cases: Record<string, unknown> = {
    asyncFunction: async function () {}, asyncArrow: async () => {}, generatorFunction: function * () {}, asyncGeneratorFunction: async function * () {},
    function: function () {}, arrow: () => {}, class: class {}, classWithAsyncMember: class { async m (): Promise<void> {} },
    asyncMethod: Methods.prototype.m, generatorMethod: Methods.prototype.g, asyncGeneratorMethod: Methods.prototype.ag, staticAsyncMethod: Methods.sa,
    asyncMethodNamedAsync: Methods.prototype.async, asyncMethodNamedLikeAFunction: Methods.prototype['async function' as 'm'], methodNamedLikeAnAsyncFunction: Methods.prototype['async function 2' as 'm'],
    objectAsyncMethod: ({ async am () {} }).am, objectGeneratorMethod: ({ * gm () {} }).gm, objectAsyncGeneratorMethod: ({ async * agm () {} }).agm,
    boundAsync: (async function () {}).bind(null), boundGenerator: (function * () {}).bind(null), boundAsyncArrow: (async () => {}).bind(null),
    proxyOfAsync: new Proxy(async function () {}, {}), proxyOfGenerator: new Proxy(function * () {}, {}), proxyOfClass: new Proxy(class {}, {}),
    // orivon:locked-global -- a test value: the target is a function or error built here, never a page global
    native: Math.max, nativeBound: Function.prototype.bind.call(Math.max, null), nativeClass: Map, nativeAsyncLooking: Object.defineProperty(function () {}, 'name', { value: 'async' }),
    functionNamedAsync: function async () {},
    viaFunction: new Function('return 1'), viaAsyncFunction: new AsyncFunction('return 1'), viaGeneratorFunction: new GeneratorFunction('yield 1'), viaAsyncGeneratorFunction: new AsyncGeneratorFunction('yield 1'),
    // orivon:locked-global -- a test value: the target is a function or error built here, never a page global
    spoofedTagAsync: Object.defineProperty(function () {}, Symbol.toStringTag, { value: 'AsyncFunction' }),
    // orivon:locked-global -- a test value: the target is a function or error built here, never a page global
    spoofedTagGenerator: Object.defineProperty(function () {}, Symbol.toStringTag, { value: 'GeneratorFunction' }),
    spoofedAsyncPrototype: Object.setPrototypeOf(function () {}, Object.getPrototypeOf(async function () {})),
    spoofedGeneratorPrototype: Object.setPrototypeOf(function () {}, Object.getPrototypeOf(function * () {})),
    asyncWithPrototypeNull: Object.setPrototypeOf(async function () {}, null),
    generatorWithFunctionPrototype: Object.setPrototypeOf(function * () {}, Function.prototype),
    asyncWithOtherPrototype: Object.setPrototypeOf(async function () {}, function () {}),
    asyncWithOverriddenToString: Object.assign(async function () {}, { toString () { return 'function () {}' } }),
    plainWithOverriddenToString: Object.assign(function () {}, { toString () { return 'async function () {}' } }),
    plainWithPrototypeProperty: Object.assign(async function () {}, { prototype: {} }),
    asyncDefaultParameter: async (a = () => {}) => a,
    otherRealmAsync: runInNewContext('(async function () {})'), otherRealmGenerator: runInNewContext('(function * () {})'),
    otherRealmAsyncGenerator: runInNewContext('(async function * () {})'), otherRealmFunction: runInNewContext('(function () {})'),
    object: {}, null: null, undefined, number: 1, string: 'async function () {}', symbol: Symbol('s'), array: [], promise: Promise.resolve(), generatorObject: (function * () {})()
  }

  it.each(['isAsyncFunction', 'isGeneratorFunction'])('%s answers as Node does for each of the %#', (name) => {
    expect(differing(name, cases)).toEqual([])
  })

  it('answers true for the kinds, which a corpus of falses proves nothing about', () => {
    expect([shim.isAsyncFunction?.(cases.asyncFunction), shim.isAsyncFunction?.(cases.asyncGeneratorFunction), shim.isGeneratorFunction?.(cases.generatorFunction), shim.isGeneratorFunction?.(cases.asyncGeneratorFunction)]).toEqual([true, true, true, true])
    expect([shim.isAsyncFunction?.(cases.generatorFunction), shim.isGeneratorFunction?.(cases.asyncFunction)]).toEqual([false, false])
  })

  /** Each way a function's source can start, written as text so that the form is what the test says. */
  const FORMS: Record<string, string> = {
    commentAfterAsync: '(async /* c */ function () {})',
    commentsEverywhere: '(async /* a */ function /* b */ * /* c */ name /* d */ () {})',
    lineCommentInParameters: '(async (a // )\n, b) => a)',
    generatorStarAfterName: '(function *g () {})',
    generatorStarBeforeName: '(function* g () {})',
    generatorStarSpaced: '(function\n*\ng () {})',
    asyncArrowParens: '(async (a) => a)',
    asyncArrowOneParameter: '(async a => a)',
    asyncArrowNoParameters: '(async () => 1)',
    asyncArrowParameterNamedAsync: '(async (async) => async)',
    arrowParameterNamedAsync: '(async => async)',
    asyncArrowDefaultsWithParens: '(async (a = (1), b = (2)) => a)',
    asyncArrowStringWithParen: '(async (a = ")", b = \'(\') => a)',
    asyncArrowTemplateWithParen: '(async (a = `)${")"}(`) => a)',
    asyncArrowRegexWithParen: '(async (a = /\\)\\(/, b = 1 / 2 / 3) => a)',
    asyncArrowRegexClass: '(async (a = /[)]/) => a)',
    asyncArrowBlockCommentWithParen: '(async (/* ) */ a) => a)',
    asyncArrowDestructuring: '(async ({ a, b = ")" }, [c, d = {}], ...e) => a)',
    asyncArrowDefaultArrow: '(async (a = () => { return ")" }) => a)',
    asyncArrowDefaultFunction: '(async (a = function () { return ")" }) => a)',
    asyncArrowNested: '(async (a = (b = (c) => (d)) => b) => a)',
    asyncArrowThenBody: '(async (a) => { return (b) => 1 })',
    methodNamedAsyncParameters: '({ async (a = ")") {} }).async',
    methodNamedAsyncNoParameters: '({ async () {} }).async',
    methodNamedAsyncSpaced: '({ async /* c */ ( ) /* d */ { } }).async',
    generatorMethodNamedAsync: '({ * async () {} }).async',
    asyncMethodNamedAsync: '({ async async () {} }).async',
    asyncMethodNamedFunction: '({ async function () {} }).function',
    methodNamedFunction: '({ function () {} }).function',
    generatorMethodNamedFunction: '({ * function () {} }).function',
    asyncGeneratorMethodNamedFunction: '({ async * function () {} }).function',
    asyncMethodNamedGet: '({ async get () {} }).get',
    getterNamedAsync: 'Object.getOwnPropertyDescriptor({ get async () { return 1 } }, "async").get',
    setterNamedAsync: 'Object.getOwnPropertyDescriptor({ set async (v) {} }, "async").set',
    asyncMethodStringName: '({ async "a b" () {} })["a b"]',
    asyncMethodNumericName: '({ async 1 () {} })[1]',
    asyncMethodComputedName: '({ async [`x${1}`] () {} }).x1',
    asyncMethodComputedNameWithAsync: '({ async [async () => 1] () {} })[async () => 1]',
    generatorMethodComputedName: '({ * [`x${1}`] () {} }).x1',
    asyncGeneratorMethodComputedName: '({ async * [`x${1}`] () {} }).x1',
    methodWithStringNamedAsync: '({ "async" () {} }).async',
    methodWithComputedNamedAsync: '({ ["async"] () {} }).async',
    methodNamedAsyncPrefix: '({ asyncFoo () {} }).asyncFoo',
    methodNamedFunctionPrefix: '({ functionFoo () {} }).functionFoo',
    asyncStaticMethod: '(class { static async m () {} }).m',
    asyncStaticGenerator: '(class { static async * m () {} }).m',
    staticGeneratorMethod: '(class { static * m () {} }).m',
    classStaticAsyncNamedAsync: '(class { static async async () {} }).async',
    constructorOfClass: '(class { constructor () {} })',
    classExtendingAsync: '(class extends (async function () {}).constructor {})',
    methodOfClassNamedAsyncGeneratorStar: '(class { async * [Symbol.asyncIterator] () {} }).prototype[Symbol.asyncIterator]',
    namedAsyncFunction: '(async function name () {})',
    namedGeneratorFunction: '(function * name () {})',
    namedAsyncGenerator: '(async function * name () {})',
    namedFunctionKeywordsLike: '(function async () {})',
    functionNamedYield: '(function yield_ () {})',
    unicodeNameAfterAsync: '(async function é () {})',
    unicodeNameLikeAsync: '({ asyncé () {} }).asyncé',
    unicodeSpaceAfterAsync: '(async function () {})',
    crossLineAsyncArrow: '(async\n(a) => a)'
  }
  const forms: Record<string, unknown> = {}
  for (const [label, source] of Object.entries(FORMS)) {
    try { forms[label] = evaluate(source) } catch { /* a form this engine does not parse is not a case */ }
  }

  it('reads every form of source text as Node reads the kind the engine recorded', () => {
    expect(Object.keys(forms).length).toBeGreaterThan(55)
    expect(differing('isAsyncFunction', forms)).toEqual([])
    expect(differing('isGeneratorFunction', forms)).toEqual([])
  })

  /** Each modifier, name and place a method can have, built by text, compared by the engine's own answer. */
  it('reads every method written with a modifier, a name and a place, as Node does', () => {
    const modifiers = ['', 'async ', '* ', 'async * ', 'async/* c */', 'async /* c */ * ', '*/* c */']
    const names: Array<[source: string, key: string]> = [['foo', 'foo'], ['async', 'async'], ['get', 'get'], ['set', 'set'], ['static', 'static'], ['function', 'function'], ['await', 'await'], ['yield', 'yield'], ['of', 'of'], ['"a b"', 'a b'], ['1', '1'], ['["c"]', 'c'], ['[`d${1}`]', 'd1'], ['asyncAsync', 'asyncAsync']]
    const parameters = ['', 'a', 'a = ")"', '{ a } = {}']
    const cases: Record<string, unknown> = {}
    for (const modifier of modifiers) {
      for (const [name, key] of names) {
        for (const parameter of parameters) {
          const label = `${modifier}${name}(${parameter})`
          try {
            cases[`object ${label}`] = (evaluate(`({ ${modifier}${name} (${parameter}) {} })`) as Record<string, unknown>)[key]
            cases[`class ${label}`] = (evaluate(`(class { ${modifier}${name} (${parameter}) {} })`) as { prototype: Record<string, unknown> }).prototype[key]
            cases[`static ${label}`] = (evaluate(`(class { static ${modifier}${name} (${parameter}) {} })`) as Record<string, unknown>)[key]
          } catch { /* a combination the grammar does not allow */ }
        }
      }
    }
    expect(Object.keys(cases).length).toBeGreaterThan(400)
    expect(Object.values(cases).filter((fn) => shim.isAsyncFunction?.(fn) === true).length).toBeGreaterThan(100)
    expect(Object.values(cases).filter((fn) => shim.isGeneratorFunction?.(fn) === true).length).toBeGreaterThan(100)
    expect(differing('isAsyncFunction', cases)).toEqual([])
    expect(differing('isGeneratorFunction', cases)).toEqual([])
  })

  it('reads every function of every kind written as an expression, over each name, parameter and spacing, as Node does', () => {
    const heads = ['function', 'function *', 'function*', 'async function', 'async function *', 'async function*', 'async /* c */ function /* d */ *']
    const names = ['', 'f', 'async', 'function', 'yield_', '$']
    const cases: Record<string, unknown> = {}
    for (const head of heads) {
      for (const name of names) {
        try { cases[`${head} ${name}`] = evaluate(`(${head} ${name} (a, b = ")") {})`) } catch { /* a name a function expression cannot have */ }
      }
    }
    for (const params of ['()', '(a)', '(a, b)', 'a', '({ a, b })', '([a, b])', '(a = ")")', '(a = `)`)', '(...a)']) {
      cases[`arrow ${params}`] = evaluate(`(${params} => 1)`)
      cases[`async arrow ${params}`] = evaluate(`(async ${params} => 1)`)
      cases[`async arrow block ${params}`] = evaluate(`(async ${params} => { return 1 })`)
    }
    expect(differing('isAsyncFunction', cases)).toEqual([])
    expect(differing('isGeneratorFunction', cases)).toEqual([])
  })

  it('classifies by the prototype chain when the parameters of an `async (` cannot be read to the end', () => {
    expect(kindOfSource('async (a = "', evaluate('(async (a) => a)') as object)).toEqual({ async: true, generator: false })
    expect(kindOfSource('async (a = "', evaluate('({ async () {} }).async') as object)).toEqual({ async: false, generator: false })
    expect(kindOfSource('async (a = "')).toEqual({ async: false, generator: false })
  })

  it('does not run a function, read a property of it, call a trap of a Proxy or ask a toString of the app\'s', () => {
    const ran: string[] = []
    const handler = new Proxy({}, { get: (_target, name) => { ran.push(String(name)); return undefined } })
    const proxy = new Proxy(async function () {}, handler)
    // orivon:locked-global -- a test value: the target is a function or error built here, never a page global
    const lying = Object.defineProperty(Object.assign(async function () { ran.push('called') }, { toString: () => { ran.push('toString'); return 'function () {}' } }), Symbol.toStringTag, { value: 'Nope' })
    expect([shim.isAsyncFunction?.(proxy), shim.isGeneratorFunction?.(proxy), shim.isAsyncFunction?.(lying)]).toEqual([false, false, true])
    expect(ran).toEqual([])
  })

  it('is not taken in by an app that replaces Function.prototype.toString after the module loaded', () => {
    const { toString } = Function.prototype
    Function.prototype.toString = function () { return 'async function () {}' }
    try {
      expect(shim.isAsyncFunction?.(function () {})).toBe(false)
      expect(shim.isAsyncFunction?.(async function () {})).toBe(true)
    } finally {
      Function.prototype.toString = toString
    }
  })
})

describe('isNativeError', () => {
  class Mine extends Error {}
  const otherRealm = runInNewContext('({ error: new Error("o"), type: new TypeError("t"), aggregate: new AggregateError([]) })') as Record<string, unknown>
  const thrown = (() => { try { (null as unknown as { x: { y: unknown } }).x.y } catch (error) { return error } })()
  const cases: Record<string, unknown> = {
    error: new Error('e'), typeError: new TypeError('t'), rangeError: new RangeError('r'), syntaxError: new SyntaxError('s'), evalError: new EvalError('e'), uriError: new URIError('u'),
    aggregate: new AggregateError([new Error('x')], 'a'), subclass: new Mine('m'), thrownByTheEngine: thrown,
    withCause: new Error('c', { cause: new Error('inner') }), withNonCloneableCause: new Error('c', { cause: () => {} }), withSymbolCause: new Error('c', { cause: Symbol('s') }),
    domException: new DOMException('d', 'AbortError'), abortReason: AbortSignal.abort().reason as unknown, timeoutReason: undefined,
    otherRealmError: otherRealm.error, otherRealmTypeError: otherRealm.type, otherRealmAggregate: otherRealm.aggregate,
    errorWithNoPrototype: Object.setPrototypeOf(new Error('n'), null), errorWithObjectPrototype: Object.setPrototypeOf(new Error('n'), Object.prototype),
    // orivon:locked-global -- a test value: the target is a function or error built here, never a page global
    errorWithOwnTag: Object.assign(new Error('t'), { [Symbol.toStringTag]: 'Nope' }), errorWithGetterName: Object.defineProperty(new Error('g'), 'name', { get () { throw new Error('read') } }),
    objectCreateErrorPrototype: Object.create(Error.prototype), objectCreateAnError: Object.create(new Error('p')), prototypeObject: Error.prototype,
    asPlainObject: { name: 'Error', message: 'x', stack: 'Error: x\n    at y' }, tagged: { [Symbol.toStringTag]: 'Error' }, thenable: { then () {} },
    proxyOfError: new Proxy(new Error('p'), {}), proxyOfPlainObject: new Proxy({}, {}), errorFunction: Error, function: () => {}, date: new Date(0), map: new Map(),
    null: null, undefined, number: 1, string: 'Error: x', symbol: Symbol('s'), bigint: 1n, array: [new Error('in array')]
  }

  it('answers as Node does for every kind of value and every origin of an error', () => {
    expect(differing('isNativeError', cases)).toEqual([])
    expect(shim.isNativeError?.(cases.objectCreateErrorPrototype)).toBe(false)
    expect(shim.isNativeError?.(cases.error)).toBe(true)
  })

  it('does not run a getter or a trap, and changes nothing of the value', () => {
    const ran: string[] = []
    const trap = new Proxy({}, { get: (_target, name) => { ran.push(String(name)); return undefined } })
    const error = new Error('x')
    const before = Object.getOwnPropertyNames(error)
    expect([shim.isNativeError?.(new Proxy(new Error('p'), trap)), shim.isNativeError?.(new Proxy({}, trap)), shim.isNativeError?.(cases.errorWithGetterName)]).toEqual([false, false, true])
    expect(shim.isNativeError?.(error)).toBe(true)
    expect(Object.getOwnPropertyNames(error)).toEqual(before)
    expect(ran).toEqual([])
  })

  describe('in an engine without Error.isError', () => {
    const isError = (Error as unknown as { isError?: unknown }).isError
    afterEach(() => {
      ;(Error as unknown as { isError?: unknown }).isError = isError
      vi.resetModules()
    })

    /** The module as an engine that has no `Error.isError` loads it: the checks take their intrinsics when the module loads. */
    async function withoutIsError (): Promise<(value: unknown) => boolean> {
      delete (Error as unknown as { isError?: unknown }).isError
      vi.resetModules()
      const loaded = await import('../brand-checks.js')
      ;(Error as unknown as { isError?: unknown }).isError = isError
      return loaded.isNativeError
    }

    it('asks a structured clone, and answers as Node does for every origin of an error but the five the note names', async () => {
      const probe = await withoutIsError()
      const answers = Object.fromEntries(Object.entries(cases).map(([label, value]) => [label, probe(value)]))
      const differs = Object.entries(cases).filter(([label, value]) => answers[label] !== real.isNativeError?.(value)).map(([label]) => label)
      expect(differs.sort()).toEqual(['errorWithGetterName', 'errorWithNoPrototype', 'errorWithObjectPrototype', 'withNonCloneableCause', 'withSymbolCause'])
      expect(answers.error).toBe(true)
      expect(answers.otherRealmTypeError).toBe(true)
      expect(answers.objectCreateErrorPrototype).toBe(false)
      expect(answers.asPlainObject).toBe(false)
      expect(answers.tagged).toBe(false)
    })
  })
})

describe('isCryptoKey', () => {
  it('is true for a key of the platform and false for what is not one, as Node answers', async () => {
    const key = await webcrypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign'])
    const impostors: Record<string, unknown> = {
      key, secretKeyObject: createSecretKey(Buffer.from('k')), plain: {}, objectCreateKeyPrototype: Object.create(CryptoKey.prototype), keyPrototype: CryptoKey.prototype,
      tagged: { [Symbol.toStringTag]: 'CryptoKey' }, shapedLikeAKey: { type: 'secret', extractable: true, algorithm: {}, usages: [] },
      null: null, undefined, number: 1, string: 'key', symbol: Symbol('s'), function: () => {}
    }
    expect(differing('isCryptoKey', impostors)).toEqual([])
    expect(shim.isCryptoKey?.(key)).toBe(true)
    expect(shim.isCryptoKey?.(impostors.secretKeyObject)).toBe(false)
  })

  it('is answered by the engine\'s own `type` getter, so a Proxy of a key is what that getter says: Node\'s, written in script, passes it on; a platform object\'s throws', async () => {
    const key = await webcrypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign'])
    expect(real.isCryptoKey?.(new Proxy(key, {}))).toBe(true)
    // A getter of a platform object (`CryptoKey` in a page) throws for any `this` without the slot, a Proxy included.
    class PlatformKey {
      static readonly #keys = new WeakSet<object>()
      constructor () { PlatformKey.#keys.add(this) }
      get type (): string {
        if (!PlatformKey.#keys.has(this)) throw new TypeError('Illegal invocation')
        return 'secret'
      }
    }
    vi.stubGlobal('CryptoKey', PlatformKey)
    try {
      vi.resetModules()
      const loaded = await import('../brand-checks.js')
      const made = new PlatformKey()
      expect([loaded.isCryptoKey(made), loaded.isCryptoKey(new Proxy(made, {})), loaded.isCryptoKey(Object.create(PlatformKey.prototype)), loaded.isCryptoKey({})]).toEqual([true, false, false, false])
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })

  it('is false, and nothing of the engine is asked, when the engine has no CryptoKey', async () => {
    vi.stubGlobal('CryptoKey', undefined)
    try {
      vi.resetModules()
      const loaded = await import('../brand-checks.js')
      expect([loaded.isCryptoKey({}), loaded.isCryptoKey(null), loaded.isCryptoKey(1)]).toEqual([false, false, false])
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })

  it('does not read a property of a value that is no key', () => {
    const ran: string[] = []
    const reads = { get type (): string { ran.push('type'); return 'secret' }, get algorithm (): object { ran.push('algorithm'); return {} } }
    expect(shim.isCryptoKey?.(reads)).toBe(false)
    expect(ran).toEqual([])
  })
})

describe('isFloat16Array', () => {
  class Mine extends Float16Array {}
  const cases: Record<string, unknown> = {
    float16: new Float16Array(2), empty: new Float16Array(0), subclass: new Mine(1), onOtherBuffer: new Float16Array(new ArrayBuffer(8), 2, 2),
    float32: new Float32Array(1), float64: new Float64Array(1), int16: new Int16Array(1), uint16: new Uint16Array(1), uint8: new Uint8Array(1), buffer: Buffer.from('ab'),
    bigInt64: new BigInt64Array(1), dataView: new DataView(new ArrayBuffer(2)), arrayBuffer: new ArrayBuffer(2), array: [1],
    // orivon:locked-global -- a test value: the target is a function or error built here, never a page global
    taggedFloat16: { [Symbol.toStringTag]: 'Float16Array' }, uint8WithTag: Object.defineProperty(new Uint8Array(1), Symbol.toStringTag, { value: 'Float16Array' }),
    objectCreateFloat16Prototype: Object.create(Float16Array.prototype), float16Prototype: Float16Array.prototype, proxyOfFloat16: new Proxy(new Float16Array(1), {}),
    otherRealm: runInNewContext('new Float16Array(2)') as unknown, null: null, undefined, number: 1, string: 'Float16Array', function: () => {}, float16Constructor: Float16Array
  }

  it('answers as Node does for every typed array, a tag that says Float16Array and a Proxy of one', () => {
    expect(differing('isFloat16Array', cases)).toEqual([])
    expect(shim.isFloat16Array?.(cases.float16)).toBe(true)
    expect(shim.isFloat16Array?.(cases.subclass)).toBe(true)
    expect(shim.isFloat16Array?.(cases.uint8WithTag)).toBe(false)
    expect(shim.isFloat16Array?.(cases.proxyOfFloat16)).toBe(false)
  })

  it('does not read a property of the value or call a trap', () => {
    const ran: string[] = []
    const trap = new Proxy({}, { get: (_target, name) => { ran.push(String(name)); return undefined } })
    expect(shim.isFloat16Array?.(new Proxy(new Float16Array(1), trap))).toBe(false)
    expect(ran).toEqual([])
  })
})
