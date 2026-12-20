// How `inspect` prints the page's `URL` and `URLSearchParams`, which have no `inspect.custom` of their own (Node's classes do),
// so each prints through the inspectors util-inspect.ts carries. A class that extends Node's and answers `undefined` for the
// symbol is the page's class as `inspect` meets it; every case prints it beside Node's own class.

import * as nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import { inspect } from '../util-inspect.js'

const custom = Symbol.for('nodejs.util.inspect.custom')

/** The page's two classes as `inspect` meets them: Node's, without an inspector, and named as the page's are. */
const named = {
  URL: class extends globalThis.URL {
    get [custom] (): undefined { return undefined }
  },
  URLSearchParams: class extends globalThis.URLSearchParams {
    get [custom] (): undefined { return undefined }
  }
}
const PageURL = named.URL
const PageSearchParams = named.URLSearchParams

const HREFS = [
  'https://a.example/x?y=1#z', 'https://user:pw@host.example:8080/p/a/t/h?q=1&r=%20s#frag', 'file:///tmp/a%20b',
  'data:text/plain,hi', 'http://[::1]/', 'https://xn--e28h.example/é?é=1'
]
const QUERIES = ['', 'a=1', 'a=1&b=2', 'a=1&a=2&b=%F0%9F%98%80', 'k', 'q=it%27s+a+"test"', Array.from({ length: 12 }, (_, i) => `key${i}=value number ${i}`).join('&')]
const OPTIONS: Array<Record<string, unknown>> = [
  {}, { depth: 0 }, { depth: 1 }, { depth: null }, { compact: false }, { compact: 1 }, { breakLength: 20 }, { breakLength: Infinity },
  { colors: true }, { sorted: true }, { customInspect: false }, { maxStringLength: 4 }
]

describe('the page\'s URL', () => {
  it('prints its parts as Node prints its own', () => {
    for (const href of HREFS) {
      for (const options of OPTIONS) {
        expect(inspect(new PageURL(href), options), `${href} ${JSON.stringify(options)}`).toBe(nodeUtil.inspect(new URL(href), options))
      }
    }
    expect(inspect(new PageURL('https://a.example/x?y=1#z'))).toBe(
      "URL {\n  href: 'https://a.example/x?y=1#z',\n  origin: 'https://a.example',\n  protocol: 'https:',\n  username: '',\n  password: '',\n  host: 'a.example',\n  hostname: 'a.example',\n  port: '',\n  pathname: '/x',\n  search: '?y=1',\n  searchParams: URLSearchParams { 'y' => '1' },\n  hash: '#z'\n}"
    )
  })

  it('prints inside an object, an array and a Map as Node prints its own, and as an empty one past the depth', () => {
    for (const make of [(u: URL) => ({ u }), (u: URL) => [u, u], (u: URL) => new Map([['k', u]]), (u: URL) => ({ a: { b: { c: u } } }), (u: URL) => ({ list: [{ u }] })]) {
      for (const options of OPTIONS) {
        const href = HREFS[1]!
        expect(inspect(make(new PageURL(href)), options), JSON.stringify(options)).toBe(nodeUtil.inspect(make(new URL(href)), options))
      }
    }
    expect(inspect({ a: { b: { c: new PageURL(HREFS[0]!) } } })).toBe('{ a: { b: { c: URL {} } } }')
  })

  it('keeps the name of a subclass, and a property the script gave it', () => {
    class Link extends PageURL {}
    expect(inspect(new Link(HREFS[0]!))).toMatch(/^Link \{\n {2}href: /)
    const withOwn = Object.assign(new PageURL(HREFS[0]!), { note: 1 })
    expect(inspect(withOwn)).toBe(nodeUtil.inspect(new URL(HREFS[0]!)))
  })

  it('prints the bare href when custom inspection is off, as Node does for a URL', () => {
    expect(inspect(new PageURL(HREFS[0]!), { customInspect: false })).toBe(HREFS[0])
    expect(nodeUtil.inspect(new URL(HREFS[0]!), { customInspect: false })).toBe(HREFS[0])
  })

  it('leaves an inspector the script gave it in charge', () => {
    const url = new PageURL(HREFS[0]!)
    Object.defineProperty(url, Symbol.for('nodejs.util.inspect.custom'), { value: () => 'mine', configurable: true })
    expect(inspect(url)).toBe('mine')
  })
})

describe('the page\'s URLSearchParams', () => {
  it('lists its pairs as Node lists its own', () => {
    for (const query of QUERIES) {
      for (const options of OPTIONS) {
        expect(inspect(new PageSearchParams(query), options), `${query} ${JSON.stringify(options)}`).toBe(nodeUtil.inspect(new URLSearchParams(query), options))
      }
    }
    expect(inspect(new PageSearchParams('a=1&b=2'))).toBe("URLSearchParams { 'a' => '1', 'b' => '2' }")
    expect(inspect(new PageSearchParams(''))).toBe('URLSearchParams {}')
  })

  it('prints inside an object and an array as Node prints its own, and as [Object] past the depth', () => {
    for (const make of [(p: URLSearchParams) => ({ p }), (p: URLSearchParams) => [p, p], (p: URLSearchParams) => ({ a: { b: { c: p } } })]) {
      for (const options of OPTIONS) {
        expect(inspect(make(new PageSearchParams('a=1&b=2')), options), JSON.stringify(options)).toBe(nodeUtil.inspect(make(new URLSearchParams('a=1&b=2')), options))
      }
    }
    expect(inspect({ a: { b: { c: new PageSearchParams('a=1') } } })).toBe('{ a: { b: { c: [Object] } } }')
  })

  it('shows what was appended, set and deleted since it was made', () => {
    const params = new PageSearchParams('a=1&b=2')
    params.append('c', '3')
    params.delete('a')
    params.set('b', '4')
    expect(inspect(params)).toBe("URLSearchParams { 'b' => '4', 'c' => '3' }")
  })
})
