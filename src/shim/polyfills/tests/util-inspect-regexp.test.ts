// A regular expression whose prototype is gone prints, in Node, as `new RegExp(value)` would: the pattern's own source
// and flags, read from its internal slots, never from properties it no longer inherits. The shim prints the same text
// without making a pattern of the value. Each case is held to Node's own answer.

import * as nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import { inspect } from '../util-inspect.js'

const bare = (pattern: RegExp): RegExp => Object.setPrototypeOf(pattern, null) as RegExp

function cases (): Array<[string, unknown]> {
  const withKeys = Object.assign(bare(/a+b/dgimsuy), { a: 1, [Symbol('s')]: 'x' })
  // orivon:locked-global -- a pattern built for a comparison test, never a page global
  const ownSourceAndFlags = Object.defineProperties(bare(/real/i), { source: { value: 'fake', enumerable: true }, flags: { value: 'gy', enumerable: true } })
  return [
    ['every flag but v', bare(/a+b/dgimsuy)],
    ['the v flag', bare(new RegExp('[\\p{L}--[a-z]]', 'v'))],
    ['v with the flags that go with it', bare(new RegExp('[\\q{abc|d}]x', 'dgimsvy'))],
    ['no flags', bare(/x/)],
    ['a source that must be escaped', bare(new RegExp('a/b\n[/]\\/', 'g'))],
    ['own keys', withKeys],
    ['own source and flags properties', ownSourceAndFlags],
    ['inside an object', { re: bare(/a+b/dgimsuy), v: bare(new RegExp('[\\p{L}--[a-z]]', 'v')) }],
    ['inside an array', [bare(/x/g), withKeys]]
  ]
}

describe('a regular expression with no prototype', () => {
  for (const [name, value] of cases()) {
    it(`prints as Node prints it: ${name}`, () => {
      expect(inspect(value)).toBe(nodeUtil.inspect(value))
      expect(inspect(value, { showHidden: true })).toBe(nodeUtil.inspect(value, { showHidden: true }))
      expect(inspect(value, { colors: true })).toBe(nodeUtil.inspect(value, { colors: true }))
    })
  }

  it('prints its own pattern even after RegExp.prototype\'s getters are replaced, as Node does', () => {
    const value = bare(/a+b/gi)
    const source = Object.getOwnPropertyDescriptor(RegExp.prototype, 'source') as PropertyDescriptor
    const global = Object.getOwnPropertyDescriptor(RegExp.prototype, 'global') as PropertyDescriptor
    try {
      // orivon:locked-global -- the test realm's RegExp.prototype, patched for this case and put back below
      Object.defineProperty(RegExp.prototype, 'source', { ...source, get: () => 'tampered' })
      // orivon:locked-global -- the test realm's RegExp.prototype, patched for this case and put back below
      Object.defineProperty(RegExp.prototype, 'global', { ...global, get: () => false })
      expect(inspect(value)).toBe('[RegExp: null prototype] /a+b/gi')
    } finally {
      // orivon:locked-global -- the test realm's RegExp.prototype, given back its own getter
      Object.defineProperty(RegExp.prototype, 'source', source)
      // orivon:locked-global -- the test realm's RegExp.prototype, given back its own getter
      Object.defineProperty(RegExp.prototype, 'global', global)
    }
    expect(nodeUtil.inspect(value)).toBe('[RegExp: null prototype] /a+b/gi')
  })
})
