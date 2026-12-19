// A seeded sweep over the shapes of URL Node special-cases, held to the local `node:url` field by field: every protocol it
// treats as slashed or hostless, backslashes, tabs and newlines, `@` and `:` in the wrong places, a missing or a double
// slash, ports out of range, upper-case hosts, an IDN host and its `xn--` form, an IPv6 host, a path with `%`, a query as
// a string and as an object, and `slashesDenoteHost`.

import * as nodeUrl from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { format, parse, resolve, resolveObject } from '../url.js'

type Anything = Record<string, unknown>
const nodeParse = nodeUrl.parse as unknown as (url: unknown, parseQueryString?: boolean, slashesDenoteHost?: boolean) => Anything
const nodeFormat = nodeUrl.format as unknown as (url: unknown) => string
const nodeResolveObject = (nodeUrl as unknown as { resolveObject: (from: unknown, to: unknown) => unknown }).resolveObject
const shimParse = parse as unknown as (url: unknown, parseQueryString?: boolean, slashesDenoteHost?: boolean) => Anything
const shimFormat = format as unknown as (url: unknown) => string
const shimResolveObject = resolveObject as unknown as (from: unknown, to: unknown) => unknown

function outcome (call: () => unknown): string {
  try {
    const value = call()
    if (typeof value !== 'object' || value === null) return JSON.stringify({ value })
    return JSON.stringify({ fields: Object.entries(value).map(([key, field]) => [key, key === 'query' && typeof field === 'object' && field !== null ? [Object.getPrototypeOf(field) === null, Object.entries(field)] : field]) })
  } catch (error) {
    const caught = error as { name?: string, code?: string, message?: string, input?: string }
    return JSON.stringify({ error: [caught.name, caught.code, caught.message, caught.input] })
  }
}

/** A small deterministic generator, so a failure names the same input on every run. */
function seeded (seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const protocols = ['http:', 'HTTP:', 'https:', 'ftp:', 'gopher:', 'file:', 'ws:', 'wss:', 'WSS:', 'javascript:', 'JavaScript:', 'mailto:', 'x:', 'git+ssh:', 'a.b-c+d:', '']
const slashes = ['//', '/', '\\\\', '\\', '', '///', '/\\', '////']
const auths = ['', 'user@', 'user:pw@', 'a@b@', ':@', '@', 'us%20er:p%40w@', 'user:pw:x@', 'é@', 'a%zz@', '\t@']
const hosts = [
  'example.com', 'EXAMPLE.com', 'Example.COM.', '[::1]', '[::1]:80', '[2001:DB8::1]', '[::ffff:1.2.3.4]:8080', '[]', '[a b]', '[::1', '::1]',
  'münchen.de', 'MÜNCHEN.DE', 'xn--mnchen-3ya.de', 'XN--MNCHEN-3YA.de', 'xn--iñvalid.com', 'xn--abc', 'xn--', 'a.xn--zca.test', 'ex%41mple.com', 'a%2Fb.com',
  '1.2.3.4', '0x7f.1', '1.2.3', '256.1.1.1', 'a:b', 'a:', ':80', '', 'ex ample.com', 'a\tb.com', 'a\nb.com', 'a_b.com', 'a.b.c.d.e', 'a;b.com', 'a,b.com',
  'ＥＸＡＭＰＬＥ.com', '例え。テスト', 'faß.de', 'ZWJ‍.com', 'a‌.com', '́a.com', 'a.́', 'عربي.com', 'עברית.1', '1.עברית', 'a.אב', 'אב.a', '日本語.jp',
  '😀.com', 'a­.com', 'ａｂｃ.ｃｏｍ', '１２７.0.0.1', 'a'.repeat(64) + '.com', 'é'.repeat(70) + '.com', 'a'.repeat(260), 'a-.com', '-a.com', 'a--b.com', 'xn--a-.com',
  'a<b.com', 'a"b.com', "a'b.com", 'a^b.com', 'a`b.com', 'a{b}.com', 'a|b.com', 'a\\b.com', 'a[b].com', 'a\u0001b.com', 'é\u0001.com', 'a\u007f.com', 'é\u007f.com', 'a\u0000.com',
  'localhost', 'a@b', 'ß.de', 'ǆ.com', 'ᄀ.com', 'a.b.', '.', '..', 'a..b'
]
const ports = ['', ':80', ':', ':abc', ':99999', ':0', ':080', ':1:2', ':-1', ':65536']
const paths = [
  '', '/', '/a/b', '/a b', '/%', '/%41%zz', '/a?b=1&b=2#h', '?q', '#h', '/a#b?c', '/a?b?c', '/./../x/../y', '//x', '/a\\b', '/a\tb\nc', '/é', '/a;b=c', '/a"b\'c<d>e`f{g}h|i^j',
  '/?a[]=1&a[]=2', '/p?x=%20y+z&e=&f', '/p?x=1#', '/p#?x', '?', '#', '/a%2Fb', '/../..', '/a/..', '/a/.', '/a/b/', '\\a\\b?c\\d#e\\f'
]

function generated (count: number, seed: number): string[] {
  const next = seeded(seed)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!
  const inputs: string[] = []
  for (let i = 0; i < count; i++) {
    const protocol = pick(protocols)
    const text = protocol + pick(slashes) + pick(auths) + pick(hosts) + pick(ports) + pick(paths)
    inputs.push(next() < 0.1 ? `  \t${text}\n ` : text)
  }
  return inputs
}

const inputs = generated(12000, 20261219)

describe('the legacy url API over a seeded sweep', () => {
  beforeAll(() => { process.noDeprecation = true })
  afterAll(() => { process.noDeprecation = false })

  it('is mostly URLs Node parses, with a share of hosts it refuses', () => {
    const refused = inputs.filter((input) => outcome(() => nodeParse(input)).startsWith('{"error"')).length
    expect(refused).toBeGreaterThan(inputs.length / 100)
    expect(refused).toBeLessThan(inputs.length / 2)
  })

  it.each([[false, false], [true, false], [false, true], [true, true]])('parse with parseQueryString %s and slashesDenoteHost %s answers as Node does for every input', (parseQueryString, slashesDenoteHost) => {
    const wrong: string[] = []
    for (const input of inputs) {
      const ours = outcome(() => shimParse(input, parseQueryString, slashesDenoteHost))
      const node = outcome(() => nodeParse(input, parseQueryString, slashesDenoteHost))
      if (ours !== node) wrong.push(`${JSON.stringify(input)}\n  ours ${ours}\n  node ${node}`)
    }
    expect(wrong.length, wrong.slice(0, 6).join('\n')).toBe(0)
  }, 60000)

  it('format of a parsed URL, and of the same fields with a query object, answers as Node does', () => {
    const wrong: string[] = []
    for (const input of inputs.slice(0, 4000)) {
      let ours: Anything
      let node: Anything
      try { ours = shimParse(input, true) } catch { continue }
      try { node = nodeParse(input, true) } catch { wrong.push(`${JSON.stringify(input)}: only the shim parsed it`); continue }
      const a = outcome(() => shimFormat(ours))
      const b = outcome(() => nodeFormat(node))
      if (a !== b) wrong.push(`${JSON.stringify(input)}\n  ours ${a}\n  node ${b}`)
      const bare = { ...node, query: { x: ['1', '2'], y: 'a b' }, search: null, href: undefined }
      const c = outcome(() => shimFormat(bare))
      const d = outcome(() => nodeFormat(bare))
      if (c !== d) wrong.push(`${JSON.stringify(input)} with a query object\n  ours ${c}\n  node ${d}`)
    }
    expect(wrong.length, wrong.slice(0, 6).join('\n')).toBe(0)
  }, 60000)

  it('resolveObject of two generated URLs, and the format of the result, answer as Node does', () => {
    const wrong: string[] = []
    const next = seeded(7)
    for (let i = 0; i < 4000; i++) {
      const from = inputs[Math.floor(next() * inputs.length)]!
      const to = inputs[Math.floor(next() * inputs.length)]!
      const ours = outcome(() => shimResolveObject(from, to))
      const node = outcome(() => nodeResolveObject(from, to))
      if (ours !== node) wrong.push(`${JSON.stringify(from)} + ${JSON.stringify(to)}\n  ours ${ours}\n  node ${node}`)
      const a = outcome(() => resolve(from, to))
      const b = outcome(() => nodeUrl.resolve(from, to))
      if (a !== b) wrong.push(`resolve ${JSON.stringify(from)} + ${JSON.stringify(to)}\n  ours ${a}\n  node ${b}`)
    }
    expect(wrong.length, wrong.slice(0, 6).join('\n')).toBe(0)
  }, 60000)
})
