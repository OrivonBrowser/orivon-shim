// The filter an app gives a `session.webRequest` listener: its `urls` and `excludeUrls` are match patterns, read as
// Chromium reads them, and `types` names the kinds of request the listener hears.

import { describe, expect, it, vi } from 'vitest'
import { parseFilter, parsePattern } from '../web-request-filter.js'

const matches = (pattern: string, address: string): boolean => parsePattern(pattern).matches(new URL(address))

describe('a URL pattern', () => {
  it('matches the scheme, the host and the path, where only * stands for anything and ? is itself', () => {
    expect([
      matches('https://www.youtube.com/watch?*', 'https://www.youtube.com/watch?v=abc'),
      matches('https://www.youtube.com/watch?*', 'https://www.youtube.com/watchlater'),
      matches('https://www.youtube.com/sw.js_data', 'https://www.youtube.com/sw.js_data'),
      matches('https://www.youtube.com/sw.js_data', 'https://www.youtube.com/sw.js_data?x=1'),
      matches('https://www.youtube.com/sw.js_data', 'http://www.youtube.com/sw.js_data')
    ]).toEqual([true, false, true, false, false])
  })

  it('* as the scheme is http or https, and * as the host any host', () => {
    expect([
      matches('*://*/*', 'http://a.test/'),
      matches('*://*/*', 'https://b.test/x?y'),
      matches('*://*/*', 'ws://a.test/'),
      matches('https://*/*', 'http://a.test/'),
      matches('http://*/*', 'http://127.0.0.1:8080/x')
    ]).toEqual([true, true, false, false, true])
  })

  it('*. before a host matches the host and every name under it, never an address', () => {
    expect([
      matches('https://*.example.com/*', 'https://example.com/'),
      matches('https://*.example.com/*', 'https://a.b.example.com/x'),
      matches('https://*.example.com/*', 'https://badexample.com/'),
      matches('https://*.example.com/*', 'https://example.com.evil.test/'),
      matches('https://EXAMPLE.com./*', 'https://example.com/')
    ]).toEqual([true, true, false, false, true])
  })

  it('a port given is the port of the address, its scheme\'s own when it names none; a pattern with none, or *, takes any', () => {
    expect([
      matches('http://127.0.0.1:8080/*', 'http://127.0.0.1:8080/'),
      matches('http://127.0.0.1:8080/*', 'http://127.0.0.1:8081/'),
      matches('https://a.test:443/*', 'https://a.test/'),
      matches('http://127.0.0.1:*/*', 'http://127.0.0.1:9/'),
      matches('http://127.0.0.1/*', 'http://127.0.0.1:9/')
    ]).toEqual([true, false, true, true, true])
  })

  it('a path that ends in /* matches the path without it; <all_urls> matches every address', () => {
    expect([
      matches('https://a.test/api/*', 'https://a.test/api'),
      matches('https://a.test/api/*', 'https://a.test/apis'),
      matches('<all_urls>', 'https://a.test/'),
      matches('<all_urls>', 'http://127.0.0.1:1/x')
    ]).toEqual([true, false, true, true])
  })

  it('one Chromium refuses is a TypeError that names the pattern and what is wrong with it', () => {
    const refusal = (pattern: string): unknown => { try { parsePattern(pattern) } catch (error) { return error } }
    expect(refusal('youtube.com')).toEqual(new TypeError('Invalid url pattern youtube.com: Missing scheme separator.'))
    expect(refusal('https:/a.test/')).toEqual(new TypeError('Invalid url pattern https:/a.test/: Wrong scheme type.'))
    expect(refusal('https://a.test')).toEqual(new TypeError('Invalid url pattern https://a.test: Empty path.'))
    expect(refusal('https:///x')).toEqual(new TypeError('Invalid url pattern https:///x: Empty host.'))
    expect(refusal('https://a.*.test/')).toEqual(new TypeError('Invalid url pattern https://a.*.test/: Invalid host wildcard.'))
    expect(refusal('https://a.test:x/')).toEqual(new TypeError('Invalid url pattern https://a.test:x/: Invalid port.'))
  })
})

describe('a filter', () => {
  const xhr = (address: string): [URL, 'xhr'] => [new URL(address), 'xhr']

  it('holds a request one of its urls matches and none of its excludeUrls, of a type it lists or of any where it lists none', () => {
    const filter = parseFilter({ urls: ['https://*/*'], excludeUrls: ['https://ads.test/*'], types: ['xhr', 'media'] }, () => {})
    expect([
      filter.matches(...xhr('https://a.test/')),
      filter.matches(...xhr('https://ads.test/x')),
      filter.matches(new URL('https://a.test/'), 'other'),
      parseFilter({ urls: ['https://*/*'] }, () => {}).matches(new URL('https://a.test/'), 'other')
    ]).toEqual([true, false, false, true])
  })

  it('an empty urls matches every address and says once that <all_urls> is the way to ask for that', () => {
    const warn = vi.fn()
    expect(parseFilter({ urls: [] }, warn).matches(...xhr('https://a.test/'))).toBe(true)
    expect(warn.mock.calls).toEqual([['The urls array in WebRequestFilter is empty, which is deprecated. Please use \'<all_urls>\' to match all URLs.']])
  })

  it('a filter with no urls, or a type Electron does not name, is a TypeError', () => {
    expect(() => parseFilter({ types: ['xhr'] }, () => {})).toThrow(new TypeError('Parameter \'filter\' must have property \'urls\'.'))
    expect(() => parseFilter({ urls: ['<all_urls>'], types: ['fetch'] }, () => {})).toThrow(new TypeError('Invalid type fetch'))
  })
})

describe('a pattern of a scheme of the app\'s', () => {
  const every = (pattern: string, address: string): boolean => parsePattern(pattern).matches(new URL(address))

  it('leaves the fragment out and reads the host in any case', () => {
    expect(every('app://bundle/api/delete', 'app://bundle/api/delete#x')).toBe(true)
    expect(every('app://Bundle/api/*', 'app://BUNDLE/api/delete')).toBe(true)
    expect(every('app://bundle/api/delete', 'app://bundle/api/Delete')).toBe(false)
    expect(every('app://bundle/api/delete', 'app://other/api/delete')).toBe(false)
  })
})
