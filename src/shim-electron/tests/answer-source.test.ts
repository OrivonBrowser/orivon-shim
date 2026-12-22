// Which answers may become a document of the app's own origin: never one another site gave, however a handler passes it on, nor one
// at an address of the web or a `data:` address.

import { describe, expect, it } from 'vitest'
import { inertType, markFetched, markOtherSite, markServed, otherSiteOf, sourceOf } from '../answer-source.js'

const at = (address: string): string => address
/** An answer whose address is `url`, and its clones', as the browser's are. */
const answered = (url = ''): Response => {
  // orivon:locked-global -- a test's own `Response`
  const made = Object.defineProperty(new Response('<p>x</p>'), 'url', { value: url })
  const clone = made.clone.bind(made)
  // orivon:locked-global -- a test's own `Response`
  return Object.defineProperty(made, 'clone', { configurable: true, value: () => Object.defineProperty(clone(), 'url', { value: url }) })
}

describe('the source of an answer', () => {
  it('another site\'s answer is known as it is and in an answer made of its body, not in one made of its text', async () => {
    const answer = answered('https://other.test/a')
    markOtherSite(answer, 'https://other.test/a')
    expect(otherSiteOf(answer)).toBe('https://other.test/a')
    const wrapped = new Response(answer.body, { headers: { 'content-type': 'text/html' } })
    expect(sourceOf(at('app://-/a'), wrapped)).toEqual({ own: false, site: 'https://other.test/a' })
    expect(sourceOf(at('app://-/a'), new Response(await wrapped.text()))).toEqual({ own: true })
  })

  it('a handler\'s own answer is the app\'s under its own scheme and file:, and never under http, https or data', () => {
    expect(['app://-/a', 'file:///a.html', 'http://other.test/', 'https://app.local/index.html', 'http://localhost:3000/', 'data:text/html,x'].map((address) => sourceOf(address, answered()).own))
      .toEqual([true, true, false, false, false, false])
    // The scheme redirected to an address of the web that a handler answers too.
    const redirected = answered()
    markServed(redirected, 'https://app.local/b')
    expect(sourceOf('app://-/a', redirected)).toEqual({ own: false })
  })

  it('what the browser\'s own fetch answered is known by its address: another site\'s, its clones and their bodies too, and never the Web3site\'s own file', () => {
    const home = 'https://site.test'
    const answer = markFetched(answered('https://other.test/a'), home)
    expect([answer, answer.clone(), new Response(answer.clone().body)].map((each) => sourceOf('app://-/a', each).site)).toEqual(Array(3).fill('https://other.test/a'))
    expect(sourceOf('app://-/a', markFetched(answered('https://site.test/file.html'), home))).toEqual({ own: true })
  })

  it('an element is given another site\'s bytes as they are only where their type is no document', () => {
    expect(['image/png', 'video/mp4', 'application/pdf', 'application/pdf; x=1', 'image/svg+xml', 'text/html', 'application/xhtml+xml', 'text/plain', '', null].map(inertType))
      .toEqual([true, true, true, true, false, false, false, false, false, false])
  })
})
