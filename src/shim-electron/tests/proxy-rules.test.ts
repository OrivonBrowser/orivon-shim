// `proxyRules`, `proxyBypassRules` and the mode, as Chromium's net/docs/proxy.md and Electron's `ProxyConfig` say.

import { describe, expect, it } from 'vitest'
import { parseBypassRules, parsePacResult, parseProxyRules, pacString, proxiesByRules, readProxyConfig } from '../proxy-rules.js'

const through = (rules: string, url: string): string => pacString(proxiesByRules(parseProxyRules(rules), new URL(url)))

describe('proxyRules', () => {
  it.each([
    ['foopy:80', 'http://a.test/', 'PROXY foopy:80'],
    ['foopy', 'https://a.test/', 'PROXY foopy:80'],
    ['https://foopy', 'http://a.test/', 'HTTPS foopy:443'],
    ['socks5://foopy', 'http://a.test/', 'SOCKS5 foopy:1080'],
    ['socks://foopy:9', 'http://a.test/', 'SOCKS5 foopy:9'],
    ['socks4://foopy', 'http://a.test/', 'SOCKS foopy:1080'],
    ['http://[::1]:8080', 'http://a.test/', 'PROXY [::1]:8080'],
    ['foopy:80,bar:81,direct://', 'http://a.test/', 'PROXY foopy:80; PROXY bar:81; DIRECT'],
    ['http=foopy:80;https=socks5://bar', 'http://a.test/', 'PROXY foopy:80'],
    ['http=foopy:80;https=socks5://bar', 'https://a.test/', 'SOCKS5 bar:1080'],
    ['http=foopy;ftp=foopy2', 'ftp://a.test/', 'PROXY foopy2:80'],
    ['http=foopy', 'https://a.test/', 'DIRECT'],
    ['http=foopy,direct://;socks=bar', 'https://a.test/', 'SOCKS bar:1080'],
    ['socks=socks5://bar', 'http://a.test/', 'SOCKS5 bar:1080'],
    ['http=a;https=b', 'ws://x.test/', 'PROXY b:80'],
    ['http=a;socks=s', 'wss://x.test/', 'SOCKS s:1080'],
    ['ftp://nothing;quic://x:1', 'http://a.test/', 'DIRECT'],
    ['user:secret@foopy', 'http://a.test/', 'DIRECT'],
    ['', 'http://a.test/', 'DIRECT']
  ])('%s sends %s as %s', (rules, url, expected) => {
    expect(through(rules, url)).toBe(expected)
  })
})

describe('proxyBypassRules', () => {
  it.each([
    ['foobar.com', 'http://foobar.com/', true],
    ['foobar.com', 'http://www.foobar.com/', false],
    ['*foobar.com', 'http://wwwfoobar.com/', true],
    ['*.foobar.com', 'http://www.foobar.com/', true],
    ['*.foobar.com', 'http://foobar.com/', false],
    ['.foobar.com', 'http://www.foobar.com/', true],
    ['.foobar.com', 'http://foobar.com/', false],
    ['*foobar.com:99', 'http://foobar.com:99/', true],
    ['*foobar.com:99', 'http://foobar.com/', false],
    ['foobar.com:443', 'https://foobar.com/', true],
    ['https://x.*.y.com:99', 'https://x.a.y.com:99/', true],
    ['https://x.*.y.com:99', 'http://x.a.y.com:99/', false],
    ['10.1.2.3', 'http://10.1.2.3/', true],
    ['http://[fd00::1]:99', 'http://[fd00::1]:99/', true],
    ['http://[fd00::1]:99', 'http://[fd00::1]:98/', false],
    ['192.168.1.1/16', 'http://192.168.200.7/', true],
    ['192.168.1.1/16', 'http://192.169.0.1/', false],
    ['192.168.0.0/16', 'http://name.test/', false],
    ['fd00:13::abc/33', 'http://[fd00:13::1]/', true],
    ['<local>', 'http://intranet/', true],
    ['<local>', 'http://a.test/', false],
    ['<local>', 'http://[fd00::1]/', false],
    ['a.test, b.test; c.test', 'http://c.test/', true],
    ['', 'http://localhost/', true],
    ['', 'http://app.localhost/', true],
    ['', 'http://127.8.9.1:3000/', true],
    ['', 'http://[::1]/', true],
    ['', 'http://169.254.1.1/', true],
    ['', 'http://[fe80::2]/', true],
    ['', 'http://10.0.0.1/', false],
    ['<-loopback>', 'http://localhost/', false],
    ['<-loopback>', 'http://127.0.0.1/', false],
    ['<-loopback>,127.0.0.1', 'http://127.0.0.1/', true]
  ])('%s and %s: straight %s', (rules, url, expected) => {
    expect(parseBypassRules(rules)(new URL(url))).toBe(expected)
  })
})

describe('the mode', () => {
  it.each([
    [undefined, 'direct'],
    [{}, 'direct'],
    [{ proxyRules: 'direct://' }, 'direct'],
    [{ proxyRules: 'p:1' }, 'fixed_servers'],
    [{ pacScript: 'http://x.test/p.pac' }, 'pac_script'],
    [{ proxyRules: '' }, 'direct'],
    [{ proxyRules: 'p:1;' }, 'fixed_servers'],
    [{ proxyRules: 'http=nope/x,p:1' }, 'fixed_servers'],
    [{ proxyRules: 'https=direct://;http=p:1' }, 'fixed_servers'],
    [{ mode: 'system', proxyRules: 'p:1' }, 'system'],
    [{ mode: 'direct', proxyRules: 'p:1' }, 'direct'],
    [{ mode: 'auto_detect' }, 'auto_detect']
  ])('%o is %s', (config, mode) => {
    expect(readProxyConfig(config).mode).toBe(mode)
  })

  it.each([
    [{ mode: 'fixed_servers' }, 'proxyRules names no proxy'],
    [{ proxyRules: ' ; ' }, 'proxyRules names no proxy'],
    [{ proxyRules: 'quic://x:1' }, "from 'quic://x:1' in"],
    [{ proxyRules: 'foopy:99999,bar/path' }, "from 'foopy:99999,bar/path' in"],
    [{ proxyRules: 'https=quic://x;http=ok:80' }, "from 'https=quic://x' in"],
    [{ proxyRules: 'http=ok:80;https=' }, "from 'https=' in"],
    [{ proxyRules: 'http=ok:80;htps=p:1' }, "from 'htps=p:1' in"],
    [{ proxyRules: 'http=ok:80;p:1' }, "from 'p:1' in"],
    [{ mode: 'fixed_servers', proxyRules: 'ftp://nothing' }, "from 'ftp://nothing' in"]
  ])('refuses %o, which would send requests straight that were meant for a proxy', (config, said) => {
    expect(() => readProxyConfig(config)).toThrow(said)
  })

  it.each([
    'alice:hunter2@foopy:80',
    'http://alice:hunter2@foopy:80',
    'https=http://alice:hunter2@foopy;http=ok:80',
    'alice:hun;ter2@foopy',
    'alice:hun,ter2@foopy',
    'alice:hu@nter2@foopy',
    'http=alice:x=hunter2;y@foopy'
  ])('names no user name or password of %s', (proxyRules) => {
    let message = ''
    try { readProxyConfig({ proxyRules }) } catch (error) { message = (error as Error).message }
    expect(message).toContain('proxyRules')
    expect(message).not.toMatch(/alice|hun|ter2|nter/)
  })

  it('refuses a mode Electron has not', () => {
    expect(() => readProxyConfig({ mode: 'tunnel' })).toThrow(/not a proxy mode/)
  })
})

describe('the answer of a PAC script', () => {
  it('is read as Chromium reads it', () => {
    expect(pacString(parsePacResult('PROXY a:1; SOCKS b; SOCKS5 c:3; HTTPS d; nonsense; DIRECT'))).toBe('PROXY a:1; SOCKS b:1080; SOCKS5 c:3; HTTPS d:443; DIRECT')
    expect(pacString(parsePacResult(''))).toBe('DIRECT')
  })
})
