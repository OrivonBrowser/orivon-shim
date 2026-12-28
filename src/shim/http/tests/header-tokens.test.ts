// The Link pattern accepts what Node's does, and takes a time that grows with the length of the text, not faster.

import { describe, expect, it } from 'vitest'
import { LINK_HEADER } from '../header-tokens.js'

/** Node's own pattern for one link (lib/internal/validators.js, `linkValueRegExp`). */
const NODE = /^(?:<[^>]*>)(?:\s*;\s*[^;"\s]+(?:=(")?[^;"\s]*\1)?)*$/

describe('LINK_HEADER', () => {
  const pieces = ['<', '>', ';', ' ', '=', '"', 'a', 'b', '/']

  it('accepts exactly what Node accepts, on every short text of its characters', () => {
    const tails = ['']
    for (let i = 0; i < 6; i++) {
      for (const tail of tails.filter((one) => one.length === i)) for (const piece of pieces) tails.push(tail + piece)
    }
    const differing = tails.filter((tail) => ['<u>', '<u>;', ''].some((head) => LINK_HEADER.test(head + tail) !== NODE.test(head + tail)))
    expect(differing.slice(0, 10)).toEqual([])
  })

  it('takes an ordinary link', () => {
    for (const link of ['</a.css>; rel=preload; as=style', '</b>;title="x=y"', '</c>; a="" ;b']) expect(LINK_HEADER.test(link)).toBe(true)
    for (const link of ['bad', '<u>; a="b', '<u>;="z"']) expect(LINK_HEADER.test(link)).toBe(false)
  })

  it('refuses many parameters followed by a stray quote at once', () => {
    const started = performance.now()
    expect(LINK_HEADER.test(`<u>${';a=b'.repeat(2000)}"`)).toBe(false)
    expect(performance.now() - started).toBeLessThan(500)
  })
})
