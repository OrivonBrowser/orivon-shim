// Which scripts of a document the shim runs a `Content-Security-Policy` lets run.

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { pagePolicy, sandboxOf } from '../page-policy.js'

const at = 'app://bundle/index.html'
const external = (policy: string, address: string): boolean => pagePolicy([policy], at).external(new URL(address), '')
const hash = (text: string): string => `'sha256-${createHash('sha256').update(text).digest('base64')}'`

describe('an inline script', () => {
  it('runs with no policy of scripts, with \'unsafe-inline\', or by its nonce or hash', async () => {
    const runs = async (policies: string[], nonce = ''): Promise<boolean> => await pagePolicy(policies, at).inline(nonce, 'go()')
    expect(await Promise.all([runs([]), runs(['img-src *']), runs(["default-src 'self' 'unsafe-inline'"]), runs([`script-src ${hash('go()')}`]), runs(["script-src 'nonce-n1'"], 'n1')])).toEqual([true, true, true, true, true])
    expect(await Promise.all([runs(["default-src 'self'"]), runs(["script-src 'self' 'unsafe-eval'"]), runs(["script-src 'unsafe-inline' 'nonce-n1'"]), runs([`script-src ${hash('other()')}`]), runs(["script-src 'unsafe-inline'", "script-src 'none'"])])).toEqual([false, false, false, false, false])
  })

  it('and an attribute needs \'unsafe-inline\' and no nonce or hash', () => {
    expect([pagePolicy([], at).attributes(), pagePolicy(["script-src 'unsafe-inline'"], at).attributes(), pagePolicy(["script-src 'self'"], at).attributes(), pagePolicy(["script-src 'unsafe-inline' 'nonce-a'"], at).attributes()]).toEqual([true, true, false, false])
  })
})

describe('a javascript: address', () => {
  it('is judged as an inline script element, not as an attribute', () => {
    const runs = (policy: string): boolean => pagePolicy([policy], at).javascriptAddress()
    expect([runs("script-src 'unsafe-inline'; script-src-attr 'none'"), runs("script-src-elem 'unsafe-inline'; script-src 'self'")]).toEqual([true, true])
    expect([runs("script-src 'unsafe-inline'; script-src-elem 'self'"), runs("default-src 'self'"), runs("script-src 'unsafe-inline' 'nonce-a'")]).toEqual([false, false, false])
  })
})

describe('a script at an address', () => {
  it('runs where a source of the list takes it', () => {
    expect([
      external("script-src 'self'", 'app://bundle/a.js'), external('script-src app:', 'app://other/a.js'), external('script-src app://bundle', 'app://bundle/a.js'),
      external('script-src https://*.cdn.test', 'https://a.cdn.test/x.js'), external('script-src *', 'https://other.test/x.js'), external('script-src https://cdn.test/lib/', 'https://cdn.test/lib/x.js'),
      external('img-src none', 'https://other.test/x.js')
    ]).toEqual(Array(7).fill(true))
    expect([
      external("script-src 'self'", 'app://other/a.js'), external("default-src 'none'", 'app://bundle/a.js'), external('script-src cdn.test', 'https://cdn.test/x.js'),
      external('script-src https://cdn.test/lib/', 'https://cdn.test/x.js'), external("script-src 'self' 'strict-dynamic'", 'app://bundle/a.js')
    ]).toEqual(Array(5).fill(false))
  })
})

describe('a script with an integrity', () => {
  it('runs where the list holds every digest it names', () => {
    const runs = (policy: string, integrity: string): boolean => pagePolicy([policy], at).external(new URL('app://bundle/a.js'), '', integrity)
    const [one, two] = [hash('one'), hash('two')]
    const bare = (quoted: string): string => quoted.slice(1, -1)
    expect([runs(`script-src ${one}`, bare(one)), runs(`script-src 'strict-dynamic' ${one} ${two}`, `${bare(one)} ${bare(two)}`)]).toEqual([true, true])
    expect([runs(`script-src ${one}`, bare(two)), runs(`script-src ${one}`, `${bare(one)} ${bare(two)}`), runs(`script-src ${one}`, '')]).toEqual([false, false, false])
  })
})

describe('what a page may ask for', () => {
  it('is named by connect-src, else default-src, and a redirect is matched without its path', () => {
    const asks = (policy: string, address: string, redirected = false): boolean => pagePolicy([policy], at).connect(new URL(address), redirected)
    expect([asks('img-src x', 'https://a.test/'), asks("connect-src https://a.test; default-src 'none'", 'https://a.test/x'), asks('default-src https://a.test', 'https://a.test/x'), asks('connect-src https://a.test/api/', 'https://a.test/other', true)]).toEqual([true, true, true, true])
    expect([asks("connect-src 'none'", 'https://a.test/'), asks("default-src 'self'", 'https://a.test/'), asks('connect-src https://a.test/api/', 'https://a.test/other'), asks('connect-src https://a.test', 'https://b.test/', true), asks("script-src 'none'; connect-src https://a.test", 'https://b.test/')]).toEqual([false, false, false, false, false])
  })
})

describe('a sandbox directive', () => {
  it('is read from the header, the narrowest of them', () => {
    expect([sandboxOf(null), sandboxOf("default-src 'self'"), sandboxOf('sandbox'), sandboxOf('sandbox allow-scripts allow-forms, sandbox allow-scripts')]).toEqual([undefined, undefined, [], ['allow-scripts']])
  })
})

describe('form-action', () => {
  const at = 'https://site.test/page'
  it('takes what every policy that names it lists, and everything where none does', () => {
    expect(pagePolicy(["default-src 'none'"], at).submits(new URL('https://other.test/a'))).toBe(true)
    const own = pagePolicy(["form-action 'self'"], at)
    expect([own.submits(new URL('https://site.test/a')), own.submits(new URL('https://other.test/a'))]).toEqual([true, false])
  })
})
