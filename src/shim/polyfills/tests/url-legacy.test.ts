// The legacy url API against Node's own: every call is made on the shim and on the local `node:url`, and the answers
// (every field of a parsed URL, the formatted text, the error's name, code, message and input) must be the same. The
// inputs are Node 24.11.1's own test inputs (url-legacy-cases.ts) and a seeded sweep of the shapes they stand for.

import * as nodeUrl from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import url, { format, parse, resolve, resolveObject, Url } from '../url.js'
import { chironPairs, formatCases, parseInputs, resolvePairs } from './url-legacy-cases.js'

type Anything = Record<string, unknown>
const nodeParse = nodeUrl.parse as unknown as (url: unknown, parseQueryString?: boolean, slashesDenoteHost?: boolean) => Anything
const nodeFormat = nodeUrl.format as unknown as (url: unknown, options?: unknown) => string
const nodeResolve = nodeUrl.resolve as (from: string, to: string) => string
const nodeResolveObject = (nodeUrl as unknown as { resolveObject: (from: unknown, to: unknown) => unknown }).resolveObject
const shimParse = parse as unknown as (url: unknown, parseQueryString?: boolean, slashesDenoteHost?: boolean) => Anything
const shimFormat = format as unknown as (url: unknown, options?: unknown) => string
const shimResolveObject = resolveObject as unknown as (from: unknown, to: unknown) => unknown

/** What a call answers or throws, in a form two realms' answers can be compared in. */
function outcome (call: () => unknown): unknown {
  try {
    return { value: plain(call()) }
  } catch (error) {
    const caught = error as { name?: string, code?: string, message?: string, input?: string }
    return { error: { name: caught.name, code: caught.code, message: caught.message, input: caught.input } }
  }
}

/** A parsed URL as its own enumerable fields in order, a query object with the prototype it has; anything else as it is. */
function plain (value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  const fields = Object.entries(value).map(([key, field]) => [key, key === 'query' && typeof field === 'object' && field !== null ? { prototype: Object.getPrototypeOf(field) === null ? 'null' : 'other', entries: Object.entries(field) } : field])
  return fields
}

// Node prints its own DEP0169 for each realm's first parse; the comparisons are about answers.
beforeAll(() => { process.noDeprecation = true })
afterAll(() => { process.noDeprecation = false })

const spaced = (input: string): string => `     \t  ${input}\n\t`

describe('url.parse against Node', () => {
  it.each([[false, false], [true, false], [false, true], [true, true]])('the parse tests, parseQueryString %s and slashesDenoteHost %s', (parseQueryString, slashesDenoteHost) => {
    const wrong: string[] = []
    for (const input of parseInputs) {
      for (const text of [input, spaced(input)]) {
        const ours = outcome(() => shimParse(text, parseQueryString, slashesDenoteHost))
        const node = outcome(() => nodeParse(text, parseQueryString, slashesDenoteHost))
        if (JSON.stringify(ours) !== JSON.stringify(node)) wrong.push(`${JSON.stringify(text)}: ${JSON.stringify(ours)} != ${JSON.stringify(node)}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('returns a Url, and the very object it is given when that is one', () => {
    const parsed = parse('http://a.test/x?y=1')
    expect(parsed).toBeInstanceOf(Url)
    expect(Object.getPrototypeOf(parsed)).toBe(Url.prototype)
    expect(parse(parsed as never)).toBe(parsed)
  })

  it('throws what Node throws for a hostname it refuses and for an argument that is no string', () => {
    for (const input of ['http://xn--iñvalid.com/', 'http://xn--abc/', 'http://a b\u0001é.com/', 'http://[a b]/', 'http://[::1%]/', 'http://é\u0000.com/']) {
      expect(outcome(() => shimParse(input)), input).toEqual(outcome(() => nodeParse(input)))
    }
    expect(outcome(() => shimParse('http://xn--iñvalid.com/'))).toEqual({ error: { name: 'TypeError', code: 'ERR_INVALID_URL', message: 'Invalid URL', input: 'http://xn--iñvalid.com/' } })
    for (const value of [undefined, null, 5, {}, [], Symbol.iterator, () => 1, true, 1n]) {
      expect(outcome(() => shimParse(value as never)), String(typeof value)).toMatchObject({ error: { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' } })
    }
    expect(() => shimParse(undefined)).toThrow('The "url" argument must be of type string. Received undefined')
    expect(() => shimParse(5)).toThrow('The "url" argument must be of type string. Received type number (5)')
  })
})

describe('url.format against Node', () => {
  it('formats the format tests, as a string, as the object they stand for and as a parsed URL', () => {
    const wrong: string[] = []
    for (const [input, object] of formatCases) {
      for (const [ours, node] of [
        [outcome(() => shimFormat(input)), outcome(() => nodeFormat(input))],
        [outcome(() => shimFormat(object)), outcome(() => nodeFormat(object))],
        [outcome(() => shimFormat(shimParse(input, true))), outcome(() => nodeFormat(nodeParse(input, true)))],
        [outcome(() => shimFormat(shimParse(input))), outcome(() => nodeFormat(nodeParse(input)))]
      ]) if (JSON.stringify(ours) !== JSON.stringify(node)) wrong.push(`${input}: ${JSON.stringify(ours)} != ${JSON.stringify(node)}`)
    }
    expect(wrong).toEqual([])
  })

  it('formats the parse tests the way a parsed URL of each is formatted', () => {
    for (const input of parseInputs) {
      expect(shimFormat(shimParse(input)), input).toBe(nodeFormat(nodeParse(input)))
      expect(shimFormat(input), input).toBe(nodeFormat(input))
    }
  })

  it('refuses what is neither an object nor a string, as Node does', () => {
    for (const value of [undefined, null, 5, true, Symbol.iterator, 1n, () => 1]) {
      expect(outcome(() => shimFormat(value))).toEqual(outcome(() => nodeFormat(value)))
    }
    expect(() => shimFormat(null)).toThrow('The "urlObject" argument must be one of type object or string. Received null')
  })

  describe('a WHATWG URL, with the options object', () => {
    const urls = [
      'http://user:pass@xn--lck1c3crb1723bpq4a.com/a?a=b#c', 'http://user:pw@xn--mnchen-3ya.de:8080/p?q=1#h', 'http://xn--mnchen-3ya.de/',
      'http://[::1]:80/x#f', 'https://a.test/', 'https://a.test/#', 'https://a.test/?#', 'file:///etc/hosts', 'mailto:a@b.test?x=1#y',
      'http://:pw@a.test/', 'http://u@a.test/', 'ws://xn--9ca.xn--9ca:81/%7E', 'foo://xn--mnchen-3ya/p', 'http://1.2.3.4:5/', 'data:text/plain,hi#there',
      'http://xn--mnchen-3ya.de./', 'http://a.xn--zca.test/x', 'blob:https://xn--mnchen-3ya.de/uuid', 'javascript:alert(1)//x'
    ]
    const options: unknown[] = [
      undefined, {}, { auth: false }, { auth: '' }, { auth: 0 }, { auth: 1 }, { auth: {} }, { fragment: false }, { fragment: '' }, { fragment: 1 }, { search: false },
      { search: 0 }, { unicode: true }, { unicode: 1 }, { unicode: false }, { unicode: true, auth: false }, { unicode: true, fragment: false, search: false, auth: false },
      { auth: null, unicode: null }, { fragment: undefined }, null, 0, '', false, NaN
    ]

    it.each(urls)('%s', (href) => {
      const wrong: string[] = []
      for (const given of options) {
        const ours = outcome(() => shimFormat(new URL(href), given))
        const node = outcome(() => nodeFormat(new URL(href), given))
        if (JSON.stringify(ours) !== JSON.stringify(node)) wrong.push(`${JSON.stringify(given)}: ${JSON.stringify(ours)} != ${JSON.stringify(node)}`)
      }
      expect(wrong).toEqual([])
    })

    it('refuses an options argument that is not an object, as Node does', () => {
      for (const value of [true, 1, 'test', Infinity, [], () => 1, Symbol.iterator]) {
        const ours = outcome(() => shimFormat(new URL('http://a.test/'), value))
        expect(ours).toEqual(outcome(() => nodeFormat(new URL('http://a.test/'), value)))
        expect(ours).toMatchObject({ error: { code: 'ERR_INVALID_ARG_TYPE' } })
      }
    })

    it('shows the host as Unicode and keeps the rest', () => {
      const target = new URL('http://user:pass@xn--lck1c3crb1723bpq4a.com:81/a?a=b#c')
      expect(format(target, { unicode: true })).toBe('http://user:pass@理容ナカムラ.com:81/a?a=b#c')
      expect(format(target, { unicode: true, auth: false, fragment: false, search: false })).toBe('http://理容ナカムラ.com:81/a')
    })
  })
})

describe('url.resolve and url.resolveObject against Node', () => {
  it('resolves the relative tests, and Chiron\'s, and the object each parses to', () => {
    const wrong: string[] = []
    const pairs: Array<[string, string]> = [...resolvePairs, ...chironPairs.map(([to, from]): [string, string] => [from, to])]
    for (const [from, to] of pairs) {
      const calls: Array<[() => unknown, () => unknown]> = [
        [() => resolve(from, to), () => nodeResolve(from, to)],
        [() => shimResolveObject(from, to), () => nodeResolveObject(from, to)],
        [() => shimResolveObject(shimParse(from), to), () => nodeResolveObject(nodeParse(from), to)],
        [() => shimResolveObject(shimParse(from), shimParse(to)), () => nodeResolveObject(nodeParse(from), nodeParse(to))],
        [() => shimFormat(shimResolveObject(shimParse(from), to)), () => nodeFormat(nodeResolveObject(nodeParse(from), to))]
      ]
      for (const [index, [ours, node]] of calls.entries()) {
        const a = JSON.stringify(outcome(ours))
        const b = JSON.stringify(outcome(node))
        if (a !== b) wrong.push(`${index} (${JSON.stringify(from)}, ${JSON.stringify(to)}): ${a} != ${b}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('answers the relative URL itself for an empty source, and never resolves above the root of a rooted path', () => {
    expect(shimResolveObject('', 'foo')).toBe('foo')
    expect(shimResolveObject(null, 'foo')).toBe('foo')
    expect(resolve('/one/two/three', '../../../../four')).toBe(nodeResolve('/one/two/three', '../../../../four'))
    expect(resolve('http://example.com/a', '../../../b')).toBe(nodeResolve('http://example.com/a', '../../../b'))
    expect(resolve('a/b', '../../../c')).toBe(nodeResolve('a/b', '../../../c'))
  })

  it('resolve needs strings, as Node\'s does', () => {
    for (const [from, to] of [[undefined, 'a'], ['a', undefined], [5, 'a'], ['a', null]] as Array<[unknown, unknown]>) {
      expect(outcome(() => (resolve as (a: unknown, b: unknown) => string)(from, to))).toEqual(outcome(() => (nodeResolve as (a: unknown, b: unknown) => string)(from, to)))
    }
  })
})

describe('the Url object', () => {
  it('has Node\'s own fields in Node\'s order, and every method on its prototype, enumerable as Node\'s are', () => {
    const NodeUrl = (nodeUrl as unknown as { Url: new () => object }).Url
    expect(Object.entries(new Url())).toEqual(Object.entries(new NodeUrl()))
    expect(Object.getOwnPropertyNames(Url.prototype)).toEqual(Object.getOwnPropertyNames(NodeUrl.prototype))
    for (const name of Object.getOwnPropertyNames(NodeUrl.prototype)) {
      expect(Object.getOwnPropertyDescriptor(Url.prototype, name)?.enumerable, name).toBe(Object.getOwnPropertyDescriptor(NodeUrl.prototype, name)?.enumerable)
    }
    expect([Url.name, Url.length]).toEqual([NodeUrl.name, NodeUrl.length])
    for (const [shim, node] of [[parse, nodeUrl.parse], [format, nodeUrl.format], [resolve, nodeUrl.resolve], [resolveObject, nodeResolveObject as unknown as Function]] as Array<[Function, Function]>) {
      expect([shim.name, shim.length]).toEqual([node.name, node.length])
    }
    for (const name of ['parse', 'format', 'resolve', 'resolveObject', 'parseHost'] as const) {
      expect([Url.prototype[name].name, Url.prototype[name].length]).toEqual([(NodeUrl.prototype as Record<string, Function>)[name]?.name, (NodeUrl.prototype as Record<string, Function>)[name]?.length])
    }
  })

  it('is the one the module exports, by name and on the default export', () => {
    expect(url.Url).toBe(Url)
    expect(url.parse).toBe(parse)
    expect(url.format).toBe(format)
    expect(url.resolve).toBe(resolve)
    expect(url.resolveObject).toBe(resolveObject)
  })

  it('has its methods work on a bare object of the same fields, as parseurl and http libraries use them', () => {
    const target = Object.assign(new Url(), { host: 'a.test:81' })
    target.parseHost()
    expect([target.host, target.port, target.hostname]).toEqual(['a.test:81', '81', 'a.test'])
    const parsed = new Url().parse('http://a.test/p?q=1#h', true)
    expect(plain(parsed)).toEqual(plain(nodeParse('http://a.test/p?q=1#h', true)))
    expect(parsed.resolve('../x')).toBe(nodeResolve('http://a.test/p?q=1#h', '../x'))
    expect(parsed.format()).toBe('http://a.test/p?q=1#h')
  })
})

describe('the deprecations Node prints at run time', () => {
  let warnings: Array<[string, string, string]>

  beforeEach(() => {
    vi.resetModules()
    warnings = []
    vi.stubGlobal('process', {
      emitWarning: (message: string, type: string, code: string) => { warnings.push([message, type, code]) },
      noDeprecation: false
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('url.parse warns DEP0169 once, and so does every call that parses a string', async () => {
    const fresh = await import('../url.js')
    fresh.parse('/a')
    fresh.parse('http://a.test/')
    fresh.format('http://a.test/')
    fresh.resolve('/a', 'b')
    expect(warnings).toEqual([[
      '`url.parse()` behavior is not standardized and prone to errors that have security implications. Use the WHATWG URL API instead. CVEs are not issued for `url.parse()` vulnerabilities.',
      'DeprecationWarning', 'DEP0169'
    ]])
  })

  it('format of an object or a URL, `new Url().parse` and `resolveObject` of a string do not warn; `Url#resolve` does, as `parse` of a Url does, before it gives it back', async () => {
    const fresh = await import('../url.js')
    fresh.format({ protocol: 'http:', host: 'a.test' })
    fresh.format(new URL('http://a.test/'))
    new fresh.Url().parse('/a').resolveObject('b')
    expect(warnings.map(([, , code]) => code)).toEqual([])
    new fresh.Url().parse('/a').resolve('b')
    fresh.parse(new fresh.Url() as never)
    expect(warnings.map(([, , code]) => code)).toEqual(['DEP0169'])
  })

  it('an invalid port warns DEP0170 once, with the URL in the message', async () => {
    const fresh = await import('../url.js')
    fresh.parse('http://a:b/')
    fresh.parse('http://a:c/')
    expect(warnings.map(([, type, code]) => [type, code])).toEqual([['DeprecationWarning', 'DEP0169'], ['DeprecationWarning', 'DEP0170']])
    expect(warnings[1]?.[0]).toBe('The URL http://a:b/ is invalid. Future versions of Node.js will throw an error.')
  })

  it('process.noDeprecation silences them, and the once is still spent', async () => {
    vi.stubGlobal('process', { emitWarning: (message: string, type: string, code: string) => { warnings.push([message, type, code]) }, noDeprecation: true })
    const fresh = await import('../url.js')
    fresh.parse('http://a:b/')
    vi.stubGlobal('process', { emitWarning: (message: string, type: string, code: string) => { warnings.push([message, type, code]) }, noDeprecation: false })
    fresh.parse('http://a:b/')
    expect(warnings).toEqual([])
  })
})
