// The forms where the text the transform inserts meets another insertion or a shape of the source: each comes out as
// JavaScript the engine reads, with every line where it was. The functions no insertion can be right in stay as they were.

import { runInNewContext } from 'node:vm'
import { parse } from 'acorn'
import { describe, expect, it } from 'vitest'
import { transform } from '../../bundler/context-transform.js'
import type { Notes } from '../../bundler/context-transform.js'
import '../carrier.js'

const FORMS = [
  'async function * g () { yield; yield\n await 0 }',
  'async function * g () { f(yield); const a = [yield]; h(1, yield); return }',
  'async function * g () { yield }',
  'async function * g () { return yield }',
  'async function * g () { yield yield }',
  'async function * g () { new Promise(yield); `${yield}` ; ({ a: yield, [yield]: 1 }) }',
  'async function * g () { yield\n(a, b); yield\n`t`; yield\n/a/g; yield // c\n[a] = b }',
  'async function * g () { yield * other(); yield * (await list) }',
  'async function * g () { for (const a of b) yield; for (const a of yield) if (a) return yield }',
  'const f = async () => (await x)',
  'const f = async () => ({ a: await x })',
  'const f = async x => await x, g = async () => (a(), b)',
  'const f = async () =>\n  x\nconst g = async () => // c\n  (await x)',
  'const f = async () => await x\n(() => {})',
  'async function f () { return await a, b }',
  'async function f () { if (x) await y; else await z }',
  'async function f () { outer: for (const n of m) for await (const v of s) continue outer }',
  'async function f () { for await (const v of (0, [1])) await v }',
  'async function f () { for await (const { a = b(), [c]: d = class {}, ...e } of f) await a }',
  'async function f () { for (const v of w) for (const x of v) await x; do for (const v of w) await v\nwhile (0) }',
  'async function f () { { using a = b, c = d\n await a } using e = f; await e }',
  'async function f () { try { await 0 } catch ({ a: [b = c()] = d }) {} }',
  'async function f () { await import(a); await import(`./${b()}.js`); await import(a() ? "./b.js" : "./c.js", { with: { type: await d } }) }',
  'async function f () { new Promise((a, b)); new Promise((a, b), c); new Promise(...a); await 0 }',
  'class A { static async a () { await 0 } b = async () => await 0\n static { this.c = async () => await 1 } }',
  'async function f () {}',
  'async function f () { "use strict"; await 0 }'
]

describe('the rewritten forms', () => {
  it.each(FORMS)('%j parses and keeps its lines', (source) => {
    const made = transform(source, parse)?.code ?? source
    expect(() => parse(made, { ecmaVersion: 'latest', sourceType: 'script' })).not.toThrow()
    expect(made.split('\n')).toHaveLength(source.split('\n').length)
  })
})

describe('a function no call can be put in', () => {
  it.each([
    ['holds an `await using`', 'async function f () { await using a = b; await 0 }'],
    ['holds an `await using`', 'async function f () { for (await using a of b) await 0 }'],
    ['declares a function', 'async function f () { var a; await 0; function a () {} }'],
    ['declares a function', 'async function f () { function a () {} if (b) { function a () {} } await 0; return a() }'],
    ['declares a function', 'async function f (a) { function a () {} await 0; return arguments[0] }'],
    ['declares a function', 'async function f () { function a () {} eval("function a () {}"); await 0; return a() }'],
    ['`with`', 'async function f () { with (a) { await b } }'],
    ['`with`', 'with (a) { b = async () => { await c } }']
  ])('%s: %s', (why, source) => {
    const notes: Notes = { left: [] }
    expect(transform(source, parse, notes)?.code ?? source).toBe(source)
    expect(notes.left).toEqual([{ position: source.startsWith('with') ? source.indexOf('async') : 0, why: expect.stringContaining(why) as string }])
  })

  it('is rewritten where the block changes nothing', () => {
    for (const source of ["'use strict'; async function f (a) { function b () {} if (a) { function b () {} } await 0 }", 'async function f () { function a () {} function b () {} await 0 }']) {
      const notes: Notes = { left: [] }
      expect(transform(source, parse, notes)?.code).toContain('$os$')
      expect(notes.left).toEqual([])
    }
  })
})

describe('the text of a rewritten function', () => {
  const made = (source: string): unknown => new Function(`return ${transform(source, parse)!.code}`)()

  it('runs in a realm that has no carrier, as text sent to a worker or a frame does', async () => {
    const source = `async function read (list) { let sum = 0; for await (const v of list) sum += v; try { await Promise.reject(2) } catch (e) { sum += e }
      async function * twice () { yield * list; yield await 10 } for await (const v of twice()) sum += v
      return new Promise((resolve) => resolve(sum)) }`
    expect(await runInNewContext(`(${String(made(source))})`)([1, 2])).toBe(18)
    expect(await runInNewContext(`(${(made('async (a) => await (async () => await a)()') as () => void).toString()})`)(1)).toBe(1)
  })

  it('leaves the text of every other function, and the function that reads it, as they are', () => {
    const { toString } = Function.prototype
    expect([toString.name, toString.length, 'prototype' in toString, String(toString)]).toEqual(['toString', 0, false, 'function toString() { [native code] }'])
    expect(Object.getOwnPropertyDescriptor(Function.prototype, 'toString')).toMatchObject({ writable: true, enumerable: false, configurable: true })
    expect(String(function plain () { return 1 })).toMatch(/^function plain ?\(\) ?\{/)
    expect(() => { Reflect.apply(toString, {}, []) }).toThrow(TypeError)
  })
})
