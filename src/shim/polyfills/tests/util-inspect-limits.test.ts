// What `inspect` cannot show that Node's shows, pinned so the difference stays exactly what the support row says: a script
// cannot read a Promise's state, see through a live Proxy, list the entries of an iterator or of a weak collection, or know
// which class made an object that has no prototype. Each case prints what the shim does and what Node does.

import * as nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import { inspect } from '../util-inspect.js'

const node = nodeUtil.inspect

describe('a Promise', () => {
  it('shows as pending whatever it holds, where Node shows the value or the reason', () => {
    const resolved = Promise.resolve(1)
    const rejected = Promise.reject(new Error('no'))
    rejected.catch(() => {})
    expect(inspect(resolved)).toBe('Promise { <pending> }')
    expect(inspect(rejected)).toBe('Promise { <pending> }')
    expect(node(resolved)).toBe('Promise { 1 }')
    expect(node(rejected)).toMatch(/^Promise \{\n {2}<rejected> Error: no/)
  })

  it('shows a Promise that never settles as Node does', () => {
    const pending = new Promise(() => {})
    expect(inspect(pending)).toBe(node(pending))
    expect(inspect({ pending })).toBe(node({ pending }))
  })
})

describe('a Proxy', () => {
  it('is read through its traps, where Node reads its target', () => {
    const seen: Array<string | symbol> = []
    const traps = { get (target: object, key: string | symbol, receiver: unknown) { seen.push(key); return Reflect.get(target, key, receiver) } }
    const shimSeen = seen
    const proxy = new Proxy({ a: 1 }, traps)
    expect(inspect(proxy)).toContain('{ a: 1 }')
    expect(shimSeen.length).toBeGreaterThan(0)
    seen.length = 0
    expect(node(proxy)).toBe('{ a: 1 }')
    expect(seen).toEqual([])
  })

  it('does not print the `Proxy [ target, handler ]` form that showProxy asks for', () => {
    const proxy = new Proxy({ a: 1 }, {})
    expect(node(proxy, { showProxy: true })).toBe('Proxy [ { a: 1 }, {} ]')
    expect(inspect(proxy, { showProxy: true })).toBe('{ a: 1 }')
  })

  it('prints a Proxy of an object, an array or a function as its target', () => {
    for (const target of [{ a: 1 }, [1, 2], function f () {}]) {
      expect(inspect(new Proxy(target, {}))).toBe(node(target))
    }
  })

  it('prints a Proxy of a Map, a Set or a class as an ordinary object or function, since it holds none of their slots', () => {
    class K {}
    expect(inspect(new Proxy(K, {}))).toBe('[Function: K]')
    expect(node(new Proxy(K, {}))).toBe('[class K]')
    expect(inspect(new Proxy(new Map([[1, 2]]), {}))).toBe('Map {}')
    expect(inspect(new Proxy(new Set([1]), {}))).toBe('Set {}')
    expect(node(new Proxy(new Map([[1, 2]]), {}))).toBe('Map(1) { 1 => 2 }')
  })

  it('is known once revoked, as Node knows it', () => {
    const { proxy, revoke } = Proxy.revocable({ a: 1 }, {})
    revoke()
    expect(inspect(proxy)).toBe('<Revoked Proxy>')
    expect(inspect({ inside: proxy })).toBe(node({ inside: proxy }))
    expect(inspect({ inside: proxy })).toBe('{ inside: <Revoked Proxy> }')
  })
})

describe('an iterator and a weak collection', () => {
  it('show no entries for a Map or Set iterator, where Node lists what is left', () => {
    const map = new Map([[1, 2]])
    const set = new Set([3])
    expect(inspect(map.keys())).toBe('[Map Iterator] { <items unknown> }')
    expect(inspect(map.entries())).toBe('[Map Iterator] { <items unknown> }')
    expect(inspect(set.values())).toBe('[Set Iterator] { <items unknown> }')
    expect(inspect(set.entries())).toBe('[Set Iterator] { <items unknown> }')
    expect(node(map.entries())).toBe('[Map Entries] { [ 1, 2 ] }')
    expect(node(set.values())).toBe('[Set Iterator] { 3 }')
  })

  it('show no entries for an iterator that has run out either', () => {
    expect(inspect(new Map().keys())).toBe('[Map Iterator] { <items unknown> }')
    expect(node(new Map().keys())).toBe('[Map Iterator] {  }')
  })

  it('show no entries for a WeakMap or WeakSet under showHidden, where Node lists them', () => {
    const key = {}
    const weakMap = new WeakMap([[key, 1]])
    const weakSet = new WeakSet([key])
    expect(inspect(weakMap)).toBe(node(weakMap))
    expect(inspect(weakSet)).toBe(node(weakSet))
    expect(inspect(weakMap, { showHidden: true })).toBe('WeakMap { <items unknown> }')
    expect(inspect(weakSet, { showHidden: true })).toBe('WeakSet { <items unknown> }')
    expect(node(weakMap, { showHidden: true })).toBe('WeakMap { {} => 1 }')
    expect(node(weakSet, { showHidden: true })).toBe('WeakSet { {} }')
  })
})

describe('an object with no prototype', () => {
  it('is named `Object` when a class made it, where Node names the class', () => {
    class Foo { a = 1 }
    const instance = Object.setPrototypeOf(new Foo(), null) as object
    expect(node(instance)).toBe('[Foo: null prototype] { a: 1 }')
    expect(inspect(instance)).toBe('[Object: null prototype] { a: 1 }')
  })

  it('is named as Node names it when it is made by `Object.create(null)` or carries a tag', () => {
    const plain = Object.create(null) as Record<string | symbol, unknown>
    plain.a = 1
    expect(inspect(plain)).toBe(node(plain))
    const tagged = Object.assign(Object.create(null), { a: 1, [Symbol.toStringTag]: 'Tagged' })
    expect(inspect(tagged)).toBe(node(tagged))
    class Bare extends null { static x = 1 }
    expect(inspect(Bare)).toBe(node(Bare))
    expect(inspect(Bare.prototype)).toBe(node(Bare.prototype))
  })
})

describe('a failure to finish', () => {
  it('ends in the message Node ends in when the stack runs out', () => {
    let nested: object = {}
    for (let i = 0; i < 20000; i++) nested = { nested }
    const mine = inspect(nested, { depth: Infinity })
    const theirs = node(nested, { depth: Infinity })
    for (const output of [mine, theirs]) expect(output).toContain('[Object: Inspection interrupted prematurely. Maximum call stack size exceeded.]')
  })
})
