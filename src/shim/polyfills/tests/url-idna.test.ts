// domainToASCII and domainToUnicode against the local `node:url`, over valid, mixed-case, full-width, `ß`, joiner, bidi,
// over-long and invalid labels, over every way a domain can be refused, and over the RFC 3492 samples. Node's `URL` is
// ada, so these hold the shim's decoder and its care of the platform's host parser to ada's answers; Chromium's own IDNA
// tables are the engine's and are not seen from here, except for the one behaviour a stand-in parser reproduces: an ASCII
// `xn--` label taken as it stands.

import * as nodeUrl from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import url, { domainToASCII, domainToUnicode, format, parse } from '../url.js'
import { toASCII, toUnicode } from '../url-idna.js'

/** Node's own test pairs (test-url-domain-ascii-unicode.js). */
const nodePairs: Array<[string, string]> = [
  ['ıíd', 'xn--d-iga7r'],
  ['يٴ', 'xn--mhb8f'],
  ['www.ϧƽəʐ.com', 'www.xn--cja62apfr6c.com'],
  ['новини.com', 'xn--b1amarcd.com'],
  ['名がドメイン.com', 'xn--v8jxj3d1dzdz08w.com'],
  ['افغانستا.icom.museum', 'xn--mgbaal8b0b9b2b.icom.museum'],
  ['الجزائر.icom.fake', 'xn--lgbbat1ad8j.icom.fake'],
  ['भारत.org', 'xn--h2brj9c.org']
]

/** RFC 3492 section 7.1's sample strings, as the punycode labels they encode to. */
const rfcSamples = [
  'xn--egbpdaj6bu4bxfgehfvwxn', 'xn--ihqwcrb4cv8a8dqg056pqjye', 'xn--ihqwctvzc91f659drss3x8bo0yb', 'xn--Proprostnemluvesky-uyb24dma41a',
  'xn--4dbcagdahymbxekheh6e0a7fei0b', 'xn--i1baa7eci9glrd9b2ae1bj0hfcgg6iyaf8o0a1dig0cd', 'xn--n8jok5ay5dzabd5bym9f0cm5685rrjetr6pdxa',
  'xn--989aomsvi5e83db1d2a355cv1e0vak1dwrv93d5xbh15a0dt30a5jpsd879ccm6fea98c', 'xn--b1abfaaepdrnnbgefbadotcwatmq2g4l',
  'xn--PorqunopuedensimplementehablarenEspaol-fmd56a', 'xn--TisaohkhngthchnitingVit-kjcr8268qyxafd2f1b9g',
  'xn--3B-ww4c5e180e575a65lsy2b', 'xn--ls8h', 'xn--3-ofa1a', 'xn--7zfd', 'xn--bcher-kva', 'xn--mnchen-3ya', 'xn--n3h'
]

const mixed = [
  'EXAMPLE.COM', 'Example.Com.', 'MÜNCHEN.de', 'ＥＸＡＭＰＬＥ.com', 'ａｂｃ．ｃｏｍ', 'faß.de', 'FASS.de', 'ǆ.com', 'ß', 'ẞ', 'ς.com', 'Σ.com', 'ⓐⓑⓒ.com', 'a.b.c.d.e.f',
  'a‍b.com', 'a‌b.com', '‍.com', 'क्‍ष.com', 'क्‌ष.com', '́a.com', 'á.com', 'ə.ə', '例え。テスト', '例え｡テスト', '例え．テスト', 'a。b', 'x．y',
  'عربي.com', 'عربي1.com', '1عربي.com', 'עברית.1', '1.עברית', 'a.אב', 'אב.a', 'אב.אב', 'ab.אב1', '‏אב.com', 'a-ב.com',
  '日本語.jp', '😀.com', '👍🏽.com', 'a­b.com', 'a​b.com', 'ａ­ｂ.com', 'xn--a.com', 'XN--MNCHEN-3YA.de', 'xn--mnchen-3ya.xn--mnchen-3ya', 'Xn--mnchen-3ya.de',
  'xn--iñvalid.com', 'xn--abc', 'xn--', 'xn--a-', 'xn---', 'xn--999999999999', 'xn--zz', 'xn--ab-c', 'xn--é', 'xn--mnchen-3ya!', 'xn--.com',
  'a'.repeat(63) + '.com', 'a'.repeat(64) + '.com', 'é'.repeat(63) + '.com', 'é'.repeat(70) + '.com', 'a.'.repeat(130) + 'com', ('é.'.repeat(130)) + 'com',
  'a-.com', '-a.com', 'a--b.com', 'é-.com', '-é.com', 'ab--é.com', '٠١٢.com', '１２３', '１２３.０.０.１', '0x7f.1', '0X7F.0.0.1', '127.1', '1.2.3.4.5', '256.1.1.1', '4294967296', 'a.1', 'é.1',
  'a_b.com', 'a!b.com', 'a$b.com', 'a&b.com', 'a(b).com', 'a*b.com', 'a+b.com', 'a,b.com', 'a;b.com', 'a=b.com', 'a~b.com', "a'b.com", 'a"b.com', 'a`b.com', 'a{b}.com',
  'a b.com', 'a\tb.com', 'a\nb.com', 'a\u0000b.com', 'a\u0001b.com', 'é\u0001.com', 'a\u007f.com', 'a#b', 'a?b', 'a/b', 'a\\b', 'a:80', 'a:b', ':80', 'a@b', 'u@a.com',
  'a%41.com', 'a%zz.com', '%', 'a<b', 'a>b', 'a^b', 'a|b', 'a[b]', '[::1]', '[::1]:80', '[::', '[::1]x', '[1:2:3:4:5:6:7:8]', '[::ffff:1.2.3.4]', '[v1.x]', '[]', '',
  'x', 'y', '.', '..', 'a..b', 'a.', '.a', '...', 'localhost', 'null', 'undefined', '[object Object]', ' ', '  a  ', ' a.com', '﻿a.com'
]

describe('domainToASCII and domainToUnicode', () => {
  it('are the ones the module exports, with Node\'s arity and names', () => {
    expect(url.domainToASCII).toBe(domainToASCII)
    expect(url.domainToUnicode).toBe(domainToUnicode)
    for (const [shim, node] of [[domainToASCII, nodeUrl.domainToASCII], [domainToUnicode, nodeUrl.domainToUnicode]] as Array<[Function, Function]>) {
      expect([shim.name, shim.length]).toEqual([node.name, node.length])
    }
  })

  it.each(nodePairs)('%s is %s and back', (domain, ascii) => {
    expect(domainToASCII(domain)).toBe(ascii)
    expect(domainToUnicode(ascii)).toBe(domain)
  })

  it.each(['domainToASCII', 'domainToUnicode'] as const)('%s needs an argument, and says so as Node does', (name) => {
    const caught = (call: () => unknown): unknown => { try { call(); return undefined } catch (error) { const e = error as Error & { code?: string }; return { name: e.name, code: e.code, message: e.message } } }
    const shim = url[name] as () => string
    const node = nodeUrl[name] as () => string
    expect(caught(() => shim())).toEqual({ name: 'TypeError', code: 'ERR_MISSING_ARGS', message: 'The "domain" argument must be specified' })
    expect(caught(() => shim())).toEqual(caught(() => node()))
  })

  it('answers Node\'s answer for every domain of the corpus, valid or refused', () => {
    const wrong: string[] = []
    for (const domain of [...mixed, ...rfcSamples, ...rfcSamples.map((sample) => `${sample}.com`), ...rfcSamples.map((sample) => sample.toLowerCase())]) {
      const a = [domainToASCII(domain), nodeUrl.domainToASCII(domain)]
      if (a[0] !== a[1]) wrong.push(`domainToASCII(${JSON.stringify(domain)}): ${JSON.stringify(a[0])} != ${JSON.stringify(a[1])}`)
      const u = [domainToUnicode(domain), nodeUrl.domainToUnicode(domain)]
      if (u[0] !== u[1]) wrong.push(`domainToUnicode(${JSON.stringify(domain)}): ${JSON.stringify(u[0])} != ${JSON.stringify(u[1])}`)
    }
    expect(wrong).toEqual([])
  })

  it('turns a value that is no string into text first, as Node does, and refuses a Symbol alike', () => {
    for (const value of [null, undefined, 5, true, {}, [], ['a', 'b'], { toString: () => 'münchen.de' }, 1n, 12.5, -0, NaN]) {
      expect(domainToASCII(value), String(value)).toBe(nodeUrl.domainToASCII(value as never))
      expect(domainToUnicode(value), String(value)).toBe(nodeUrl.domainToUnicode(value as never))
    }
    expect(() => domainToASCII(Symbol.iterator)).toThrow(TypeError)
    expect(() => nodeUrl.domainToASCII(Symbol.iterator as never)).toThrow(TypeError)
  })

  it('refuses what the host parser refuses, and answers \'\' for an empty string', () => {
    expect(domainToASCII('')).toBe('')
    expect(domainToUnicode('')).toBe('')
    expect(domainToASCII('a:80')).toBe('')
    expect(domainToASCII('x')).toBe('x')
    expect(domainToASCII('a/b')).toBe('a')
    expect(domainToUnicode('xn--iñvalid.com')).toBe('')
    expect(domainToUnicode('xn--abc')).toBe('')
  })

  it('every label of a seeded sweep of scripts answers as Node does', () => {
    const next = ((seed: number) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 })(20261219)
    const ranges: Array<[number, number]> = [[0x61, 0x7a], [0x30, 0x39], [0xe0, 0xff], [0x100, 0x17f], [0x370, 0x3ff], [0x400, 0x4ff], [0x590, 0x5ff], [0x600, 0x6ff], [0x900, 0x97f], [0xe00, 0xe7f], [0x1100, 0x11ff], [0x3040, 0x30ff], [0x4e00, 0x4fff], [0xac00, 0xad00], [0xff00, 0xff5f], [0x1f600, 0x1f64f], [0x2000, 0x206f], [0x300, 0x36f], [0xd800, 0xdfff]]
    const wrong: string[] = []
    for (let i = 0; i < 4000; i++) {
      const labels: string[] = []
      for (let l = 1 + Math.floor(next() * 3); l > 0; l--) {
        let label = ''
        for (let c = 1 + Math.floor(next() * 6); c > 0; c--) {
          const [low, high] = ranges[Math.floor(next() * ranges.length)]!
          label += String.fromCodePoint(low + Math.floor(next() * (high - low + 1)))
        }
        labels.push(next() < 0.15 ? `xn--${label}` : label)
      }
      const domain = labels.join('.')
      const a = domainToASCII(domain)
      const b = nodeUrl.domainToASCII(domain)
      if (a !== b) wrong.push(`domainToASCII(${JSON.stringify(domain)}): ${JSON.stringify(a)} != ${JSON.stringify(b)}`)
      const c = domainToUnicode(a === '' ? domain : a)
      const d = nodeUrl.domainToUnicode(a === '' ? domain : a)
      if (c !== d) wrong.push(`domainToUnicode(${JSON.stringify(a)}): ${JSON.stringify(c)} != ${JSON.stringify(d)}`)
    }
    expect(wrong.slice(0, 8)).toEqual([])
  }, 60000)
})

describe('the decoder behind domainToUnicode', () => {
  it('decodes each RFC 3492 sample Node accepts to what Node answers', () => {
    const accepted = rfcSamples.filter((sample) => nodeUrl.domainToUnicode(sample.toLowerCase()) !== '')
    expect(accepted.length).toBeGreaterThan(12)
    for (const sample of accepted) expect(toUnicode(sample.toLowerCase()), sample).toBe(nodeUrl.domainToUnicode(sample.toLowerCase()))
  })

  it('keeps a label it cannot decode, and leaves a label with no xn-- as it is', () => {
    expect(toUnicode('xn--mnchen-3ya.de')).toBe('münchen.de')
    expect(toUnicode('xn--99999999999999.de')).toBe('xn--99999999999999.de')
    expect(toUnicode('xn--é.de')).toBe('xn--é.de')
    expect(toUnicode('xn--d.de')).toBe('xn--d.de')
    expect(toUnicode('münchen.de')).toBe('münchen.de')
    expect(toUnicode('')).toBe('')
  })

  it('turns a host into ASCII as ada does, \'\' for one it refuses', () => {
    expect(toASCII('MÜNCHEN.de')).toBe('xn--mnchen-3ya.de')
    expect(toASCII('Example.COM')).toBe('example.com')
    expect(toASCII('xn--mnchen-3ya.de')).toBe('xn--mnchen-3ya.de')
    expect(toASCII('xn--iñvalid.com')).toBe('')
    expect(toASCII('xn--abc')).toBe('')
    expect(toASCII('é/b')).toBe('')
    expect(toASCII('0x7f.é')).toBe('0x7f.xn--9ca')
    expect(toASCII('é.0x7f')).toBe('xn--9ca.0x7f')
    expect(toASCII('é\u0001')).toBe('xn--\u0001-9fa')
  })
})

/**
 * A `URL` whose host parser answers as Chromium's does for a host with an ASCII `xn--` label: the label is taken as it
 * stands, lower-cased and unchecked, where ada decodes it and refuses one that is not valid IDNA. Any other host goes to
 * the real parser, and the constructor reads only the `http://<host>/` form these tests build.
 */
function urlTakingXnLabelsUnchecked (Real: typeof URL): typeof URL {
  const unchecked = (host: string): boolean => /^[\x21-\x7e]*$/.test(host) && /(^|\.)xn--/i.test(host) && !/[#%/:<>?@[\\\]^|]/.test(host)
  class Unchecked extends Real {
    #host: string | undefined
    constructor (input: string | URL, base?: string | URL) {
      const host = /^http:\/\/([^/]*)\/$/.exec(String(input))?.[1]
      if (host !== undefined && unchecked(host)) {
        super('http://x/')
        this.#host = host.toLowerCase()
      } else super(input, base)
    }

    override get hostname (): string { return this.#host ?? super.hostname }
    override set hostname (value: string) {
      if (unchecked(`${value}`)) {
        this.#host = `${value}`.toLowerCase()
        return
      }
      this.#host = undefined
      super.hostname = value
    }

    override get href (): string { return this.#host === undefined ? super.href : `${super.protocol}//${this.#host}${super.pathname}${super.search}${super.hash}` }
  }
  return Unchecked
}

describe('a host parser that takes every ASCII xn-- label as it stands, as Chromium\'s does', () => {
  const RealUrl = globalThis.URL
  afterEach(() => { vi.unstubAllGlobals() })

  /** Hosts whose `xn--` label decodes to text IDNA refuses (a full-width dot, an ideographic full stop, a right-to-left override, a zero-width space, U+0080, an all-ASCII label), and the same behind other labels. */
  const spoofed = [
    'xn--googlecom-b854c.evil.example', 'xn--googlecom-bk3h.evil.example', 'xn--moc-4q0a.evil.example', 'xn--paypal-gf0c.evil.example',
    'xn--a-ba.evil.example', 'xn--Google-.evil.example', 'xn--paypal-.evil.example', 'xn--google-.com', 'xn--a.com', 'XN--GOOGLE-.COM',
    'é.xn--google-.com', 'xn--google-.é.com', 'a.xn--mnchen-3ya.xn--a', 'xn--mnchen-3ya.xn--google-.de'
  ]
  /** Hosts with an `xn--` label IDNA allows, one of which is Cyrillic text that looks Latin: both Node and the shim take them. */
  const valid = ['xn--paypallogin-kx3f.evil.example', 'xn--pypal-4ve.evil.example', 'xn--mnchen-3ya.de', 'XN--MNCHEN-3YA.DE', 'a.xn--mnchen-3ya.xn--mnchen-3ya', 'é.xn--mnchen-3ya.com']
  const thrown = (call: () => unknown): unknown => { try { return call() } catch (error) { return `THROW ${(error as { code?: string }).code}` } }

  it('is what the stand-in does: the unchecked label reaches the shim', () => {
    vi.stubGlobal('URL', urlTakingXnLabelsUnchecked(RealUrl))
    expect(new URL('http://xn--google-.com/').hostname).toBe('xn--google-.com')
    expect(nodeUrl.domainToASCII('xn--google-.com')).toBe('')
  })

  it.each([...spoofed, ...valid])('%s is answered as Node answers it by domainToASCII, domainToUnicode and parse', (host) => {
    vi.stubGlobal('URL', urlTakingXnLabelsUnchecked(RealUrl))
    expect(domainToASCII(host)).toBe(nodeUrl.domainToASCII(host))
    expect(domainToUnicode(host)).toBe(nodeUrl.domainToUnicode(host))
    expect(thrown(() => parse(`http://${host}/`).hostname)).toBe(thrown(() => nodeUrl.parse(`http://${host}/`).hostname))
  })

  it.each([...spoofed, ...valid].filter((host) => !/[^\x00-\x7f]/.test(host)))('%s: a URL for it is never formatted as a host other than the one it points to', (host) => {
    vi.stubGlobal('URL', urlTakingXnLabelsUnchecked(RealUrl))
    const shown = format(new URL(`http://${host}/`), { unicode: true })
    if (nodeUrl.domainToASCII(host) !== '') return expect(shown).toBe(nodeUrl.format(new RealUrl(`http://${host}/`), { unicode: true }))
    // Only a label IDNA allows is shown as the text it stands for; the others stay the label the URL points to.
    const shownLabel = (label: string): string => (nodeUrl.domainToUnicode(label) === '' ? label : nodeUrl.domainToUnicode(label))
    expect(shown).toBe(`http://${host.toLowerCase().split('.').map(shownLabel).join('.')}/`)
  })

  it('keeps a label it will not decode, and decodes the one it will', () => {
    vi.stubGlobal('URL', urlTakingXnLabelsUnchecked(RealUrl))
    expect(toUnicode('xn--google-.com')).toBe('xn--google-.com')
    expect(toUnicode('xn--a.com')).toBe('xn--a.com')
    expect(toUnicode('xn--googlecom-b854c.evil.example')).toBe('xn--googlecom-b854c.evil.example')
    expect(toUnicode('xn--moc-4q0a.evil.example')).toBe('xn--moc-4q0a.evil.example')
    expect(toUnicode('xn--mnchen-3ya.xn--google-.de')).toBe('münchen.xn--google-.de')
  })

  it.each(['xn--google-.com', 'xn--a.com', 'xn--googlecom-b854c.evil.example', 'xn--moc-4q0a.evil.example', 'xn--paypal-gf0c.evil.example', 'a.xn--google-'])('toASCII refuses %s', (host) => {
    vi.stubGlobal('URL', urlTakingXnLabelsUnchecked(RealUrl))
    expect(toASCII(host)).toBe('')
    expect(toASCII(`é.${host}`)).toBe('')
  })

  it('still turns a host with Unicode and a valid label into ASCII', () => {
    vi.stubGlobal('URL', urlTakingXnLabelsUnchecked(RealUrl))
    expect(toASCII('MÜNCHEN.xn--mnchen-3ya.de')).toBe('xn--mnchen-3ya.xn--mnchen-3ya.de')
    expect(toASCII('xn--mnchen-3ya.de')).toBe('xn--mnchen-3ya.de')
    expect(toASCII('xn--pypal-4ve.example')).toBe('xn--pypal-4ve.example')
  })
})
