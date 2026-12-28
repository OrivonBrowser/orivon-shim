import { describe, expect, it } from 'vitest'
import { parsePac, runPac } from '../pac-run.js'
import { pacFinder } from '../proxy-pac.js'

const functions = {
  shExpMatch: (text: string, pattern: string) => text.endsWith(pattern.replace('*', '')),
  isPlainHostName: (host: string) => !host.includes('.'),
  dnsDomainIs: (host: string, domain: string) => host.endsWith(domain)
}
const run = (body: string, host = 'a.example.com'): unknown => runPac(parsePac(`function FindProxyForURL (url, host) { ${body} }`), functions, `http://${host}/`, host)

describe('a PAC script run by its tree', () => {
  it('runs what such scripts are written in', () => {
    const script = `
      var direct = ['.local', '.lan'], ports = { web: 80 }
      function local (h) { for (var i = 0; i < direct.length; i++) { if (dnsDomainIs(h, direct[i])) return true } return false }
      function FindProxyForURL (url, host) {
        if (isPlainHostName(host) || local(host)) return 'DIRECT'
        var parts = host.toLowerCase().split('.'), last = parts[parts.length - 1]
        switch (last) { case 'onion': return 'SOCKS5 127.0.0.1:9050'; default: break }
        if (/^10\\./.test(host) || url.substring(0, 6) === 'https:') return 'DIRECT'
        const matched = ['nothing', 'com'].some((suffix) => suffix === last)
        let tries = 0
        while (tries < 3) tries++
        return matched ? \`PROXY p.example:\${ports.web + tries}\` : 'DIRECT'
      }`
    const answer = (host: string): unknown => runPac(parsePac(script), functions, `http://${host}/`, host)
    expect(answer('a.example.com')).toBe('PROXY p.example:83')
    expect(answer('printer.local')).toBe('DIRECT')
    expect(answer('a.onion')).toBe('SOCKS5 127.0.0.1:9050')
    expect(answer('10.0.0.1')).toBe('DIRECT')
  })

  it('reaches nothing of the page', () => {
    for (const name of ['globalThis', 'window', 'self', 'orivon', 'require', 'process', 'fetch', 'Function', 'eval', 'document']) {
      expect(run(`return typeof ${name}`)).toBe('undefined')
    }
    for (const value of ["''", '[]', '({})', 'shExpMatch', '(function () {})', '/a/']) {
      expect(run(`return typeof (${value}).constructor + typeof (${value}).__proto__`)).toBe('undefinedundefined')
    }
    expect(run('return typeof this')).toBe('undefined')
    expect(run('return typeof [1].map(function () { return this })[0]')).toBe('undefined')
    expect(run('return typeof Object.prototype.constructor + typeof Array.constructor + typeof Object.keys({}).constructor')).toBe('undefined'.repeat(3))
    expect(() => run("return new shExpMatch('a', 'b')")).toThrow(/not run here/)
    expect(() => run('class A {} return 1')).toThrow(/not run here/)
    expect(() => run("return import('x')")).toThrow()
  })

  it('runs a table of domains asked with hasOwnProperty, as generated scripts hold one', () => {
    const script = `
      var direct = { 'example.com': 1, 'a.test': 1 }, hasOwnProperty = Object.hasOwnProperty
      function FindProxyForURL (url, host) {
        var suffix, at = host.lastIndexOf('.')
        if (direct.hasOwnProperty(host) || Object.prototype.hasOwnProperty.call(direct, host)) return 'DIRECT'
        for (;;) {
          suffix = host.substring(at + 1)
          if (hasOwnProperty.call(direct, suffix)) return 'DIRECT; ' + Object.keys(direct).length
          if (at <= 0) return 'PROXY p.example:80'
          at = host.lastIndexOf('.', at - 1)
        }
      }`
    const answer = (host: string): unknown => runPac(parsePac(script), functions, `http://${host}/`, host)
    expect([answer('a.test'), answer('www.example.com'), answer('constructor'), answer('b.org')]).toEqual(['DIRECT', 'DIRECT; 2', 'PROXY p.example:80', 'PROXY p.example:80'])
  })

  it('runs functions used as classes, and jumps to a label, as filter-list scripts are written', () => {
    expect(run(`
      function Filter (text) { this.text = text }
      Filter.of = function (text) { return new Filter(text) }
      Filter.prototype = { matches: function (host) { return host.indexOf(this.text) >= 0 } }
      function Exact (text) { Filter.call(this, text) }
      var Between = function () {}
      Between.prototype = Filter.prototype
      Exact.prototype = new Between()
      Exact.prototype.matches = function (host) { return host === this.text }
      var filters = [Filter.of('example'), new Exact('example.com')], hits = 0, names = []
      for (var name in filters[1]) names.push(name)
      outer: for (var i = 0; i < 3; i++) { for (;;) { if (i === 1) continue outer; if (i === 2) break outer; break }; hits++ }
      for (var j = 0; j < filters.length; j++) if (filters[j].matches(host)) hits += 10
      return [hits, filters[1] instanceof Filter, filters[0] instanceof Exact, names.sort().join()].join(' ')`)).toBe('11 true false matches,text')
  })

  it('stops a script that does not end, which the script cannot catch', () => {
    expect(() => run('while (true) {}')).toThrow(/does not end/)
    expect(() => run('try { for (;;) {} } catch (e) { return 1 }')).toThrow(/does not end/)
    expect(() => run('function f () { try { f() } catch (e) { f() } } f()')).toThrow()
  })

  it('lets a script catch what it throws and answer', () => {
    expect(run("try { throw new Error('x') } catch (e) { return e.message } finally {}")).toBe('x')
  })
})

describe('what a PAC script may build', () => {
  const refused = /more than is run here/

  it('is bounded, however it is built', () => {
    expect(() => run("var a = 'aaaaaaaa'; for (var i = 0; i < 40; i++) a += a; return 'DIRECT'")).toThrow(refused)
    expect(() => run('var a = [1]; for (var i = 0; i < 40; i++) a = a.concat(a); return String(a.length)')).toThrow(refused)
    expect(() => run('var a = [1]; for (var i = 0; i < 40; i++) a.push.apply(a, a); return String(a.length)')).toThrow()
    expect(() => run("var a = ['x']; for (var i = 0; i < 40; i++) a = [a, a]; return '' + a")).toThrow(refused)
    expect(() => run("var a = ['x']; for (var i = 0; i < 40; i++) a = [a, a]; return a.join(',')")).toThrow(refused)
    expect(() => run("var a = 'aaaaaaaaaaaaaaaaaaaa'; for (var i = 0; i < 4; i++) a = a.replace(/a/g, a); return 'DIRECT'")).toThrow(refused)
    expect(() => run("try { var a = 'a'; while (true) a += a } catch (e) { return 'DIRECT' }")).toThrow(refused)
  })

  it('bounds the text a pattern is run on', () => {
    const long = "var a = 'aaaaaaaaaaaaaaaa'; for (var i = 0; i < 13; i++) a += a; "
    expect(() => run(`${long}return /b$/.test(a)`)).toThrow(refused)
    expect(() => run(`${long}return a.match('b')`)).toThrow(refused)
  })

  it('leaves what a script ordinarily does', () => {
    expect(run("var list = ['a.com', 'b.com']; list.push('c.com'); return list.concat(['d.com']).join(' ').replace(/\\./g, '-')")).toBe('a-com b-com c-com d-com')
    expect(run("return 'x'.concat('y', 'z') + [1, 2] + `${[3, 4]}`")).toBe('xyz1,23,4')
    expect(run("return 'a.b'.replace('.', function () { return '-' })")).toBe('a-b')
  })
})

describe('shExpMatch', () => {
  it('reads * and ? and nothing else as special, at a cost that does not grow with the number of *', async () => {
    const answer = async (pattern: string): Promise<unknown> => await pacFinder(`function FindProxyForURL (url) { return shExpMatch(url, ${JSON.stringify(pattern)}) ? 'PROXY p.example:1' : 'DIRECT' }`, { lookup: async () => null, fetch: async () => '' })(new URL('http://a.example.com/x'))
    const hit = await answer('*')
    const miss = await answer('nothing')
    expect(hit).not.toEqual(miss)
    for (const pattern of ['http://a.example.com/x', '*.example.com/*', 'http://?.example.com/*', '**a*', '*/x']) expect(await answer(pattern)).toEqual(hit)
    for (const pattern of ['*.example.org/*', 'http://??.example.com/*', 'a.example.com', 'http://a.example.com/x?', 'http://a+example.com/*', `${'*a'.repeat(30)}*b`]) expect(await answer(pattern)).toEqual(miss)
  })
})
