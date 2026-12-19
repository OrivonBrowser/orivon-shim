// The `util` module target beyond inherits (polyfills/tests/util.test.ts): the `util`
// package's types/deprecate/callbackify, Node's own format, inspect and their companions (their tests are util-format,
// util-inspect, util-style and util-debuglog), a Node-exact promisify, and the members the package predates.

import { format as nodeFormat, stripVTControlCharacters as nodeStrip } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import util, { _extend, callbackify, debug, debuglog, format, formatWithOptions, inspect, isArray, isDeepStrictEqual, promisify, stripVTControlCharacters, styleText, TextDecoder, TextEncoder, types } from '../util.js'

describe('promisify', () => {
  it('resolves with the callback\'s value and rejects with its error', async () => {
    const ok = promisify((value: number, cb: (err: Error | null, result?: number) => void) => { cb(null, value * 2) })
    await expect(ok(21)).resolves.toBe(42)
    const fail = promisify((cb: (err: Error | null) => void) => { cb(new Error('boom')) })
    await expect(fail()).rejects.toThrow('boom')
  })

  it('keeps `this`', async () => {
    const target = { base: 1, add (n: number, cb: (err: null, sum: number) => void) { cb(null, this.base + n) } }
    await expect(promisify(target.add).call(target, 2)).resolves.toBe(3)
  })

  // A library marks its own promise form with the registry symbol, without
  // importing util: the package's private symbol would miss it.
  it('honours a custom form under Symbol.for(\'nodejs.util.promisify.custom\')', async () => {
    const custom = Symbol.for('nodejs.util.promisify.custom')
    expect(promisify.custom).toBe(custom)
    const fn = Object.assign(() => {}, { [custom]: async () => 'custom' })
    expect(promisify(fn)).toBe(fn[custom])
  })

  it('refuses a non-function the way Node does', () => {
    expect(() => promisify(42 as unknown as () => void)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })
})

describe('the members built here', () => {
  it('format is Node\'s, on the module and on its default export', () => {
    expect(format('%s:%d %j %%', 'a', 7, { b: 1 })).toBe(nodeFormat('%s:%d %j %%', 'a', 7, { b: 1 }))
    expect(format('%s %s', { a: 1 }, [1, 2])).toBe(nodeFormat('%s %s', { a: 1 }, [1, 2]))
    expect(util.format).toBe(format)
  })

  it('inspect prints a Map, a Set and a class as Node does, and carries inspect.custom and inspect.defaultOptions', () => {
    expect(inspect({ a: 1, b: [1, 2] })).toBe('{ a: 1, b: [ 1, 2 ] }')
    expect(inspect(new Map([[1, 2]]))).toBe('Map(1) { 1 => 2 }')
    expect(inspect(new Set([1]))).toBe('Set(1) { 1 }')
    expect(inspect(class Named {})).toBe('[class Named]')
    expect(inspect.custom).toBe(Symbol.for('nodejs.util.inspect.custom'))
    expect(inspect.defaultOptions.depth).toBe(2)
    expect(util.inspect).toBe(inspect)
  })

  it('formatWithOptions, stripVTControlCharacters, styleText, debuglog and debug answer where they used to refuse', () => {
    expect(formatWithOptions({ colors: true }, '%s', 1)).toBe('1')
    expect(formatWithOptions({ colors: true }, 1)).toBe('\u001b[33m1\u001b[39m')
    expect(stripVTControlCharacters('\u001b[31mred\u001b[39m')).toBe(nodeStrip('\u001b[31mred\u001b[39m'))
    expect(styleText('red', 'x', { validateStream: false })).toBe('\u001b[31mx\u001b[39m')
    expect(typeof debuglog('surface')).toBe('function')
    expect(debug).toBe(debuglog)
    expect(util.styleText).toBe(styleText)
  })

  it('types.isProxy, isExternal and isModuleNamespaceObject answer instead of throwing', async () => {
    expect(types.isProxy(new Proxy({}, {}))).toBe(false)
    expect(types.isProxy({})).toBe(false)
    expect(types.isExternal({})).toBe(false)
    expect(types.isModuleNamespaceObject(await import('node:path'))).toBe(true)
    expect(types.isModuleNamespaceObject({})).toBe(false)
    expect(types.isModuleNamespaceObject(null)).toBe(false)
  })

  it('types answers', () => {
    expect(types.isPromise(Promise.resolve())).toBe(true)
    expect(types.isUint8Array(new Uint8Array(1))).toBe(true)
    expect(types.isDate(new Date())).toBe(true)
  })

  it('callbackify calls back with the resolved value', async () => {
    const cb = vi.fn()
    callbackify(async (n: number) => n + 1)(1, cb)
    await vi.waitFor(() => { expect(cb).toHaveBeenCalledWith(null, 2) })
  })
})

describe('members the package predates', () => {
  it('TextEncoder and TextDecoder are the platform\'s', () => {
    expect(TextEncoder).toBe(globalThis.TextEncoder)
    expect(new TextDecoder().decode(new TextEncoder().encode('é'))).toBe('é')
  })

  it('isDeepStrictEqual compares deeply and strictly', () => {
    expect(isDeepStrictEqual({ a: [1] }, { a: [1] })).toBe(true)
    expect(isDeepStrictEqual({ a: 1 }, { a: '1' })).toBe(false)
  })

  it('isDeepStrictEqual tells two URLs, two WeakSets and two functions apart, as Node does', () => {
    expect(isDeepStrictEqual(new URL('https://a.example/'), new URL('https://a.example/'))).toBe(true)
    expect(isDeepStrictEqual(new URL('https://a.example/'), new URL('https://b.example/'))).toBe(false)
    expect(isDeepStrictEqual(new WeakSet(), new WeakSet())).toBe(false)
    expect(isDeepStrictEqual(() => 1, () => 1)).toBe(false)
    const same = new WeakSet()
    expect(isDeepStrictEqual(same, same)).toBe(true)
    expect(util.isDeepStrictEqual).toBe(isDeepStrictEqual)
  })
})

// A287: real only on the package's default export, so named here too --
// otherwise a bundled CommonJS require('util')'s namespace (which never
// sees the default) hands out `undefined` for both.
describe('members real only on the util package\'s default export', () => {
  it('isArray is a real named export', () => {
    expect(isArray([1, 2, 3])).toBe(true)
    expect(isArray('not an array')).toBe(false)
  })

  it('_extend is a real named export', () => {
    expect(_extend({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 })
  })
})

describe('the default export', () => {
  it('carries every member, the legacy ones included', () => {
    expect(util.promisify).toBe(promisify)
    expect(util.inherits).toBeTypeOf('function')
    expect((util as unknown as { isArray: (value: unknown) => boolean }).isArray([])).toBe(true)
  })

  it('parses arguments as Node\'s parseArgs does', () => {
    const { parseArgs } = util as unknown as { parseArgs: (config: object) => unknown }
    const values = Object.assign(Object.create(null) as object, { file: 'a.txt', verbose: true })
    expect(parseArgs({ args: ['--file', 'a.txt', '-v', 'rest'], options: { file: { type: 'string' }, verbose: { type: 'boolean', short: 'v' } }, allowPositionals: true }))
      .toStrictEqual({ values, positionals: ['rest'] })
    expect(() => parseArgs({ args: ['--nope'] })).toThrow(expect.objectContaining({ code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION', message: "Unknown option '--nope'" }))
  })
})
