// url.fileURLToPath, url.fileURLToPathBuffer, url.pathToFileURL and url.urlToHttpOptions, each held to Node's own
// function on a corpus of inputs under both values of `windows`: the answer, or the error with its constructor, code,
// message and own properties. Node's test-url-fileurltopath.js and test-url-pathtofileurl.js inputs are in the corpus.
// Both sides run on this engine's own `URL`, so what the corpus cannot see is a difference between the page engine's
// URL parser and Node's. A call with no `windows` is held to Node's `{ windows: false }`: the shim's guest is a POSIX
// machine whatever the host, where Node's own default follows the host's platform.

import nodePath from 'node:path'
import * as hostNodeUrl from 'node:url'
import { parse as legacyParse } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Buffer as ShimBuffer } from '../buffer.js'
import { fileURLToPath, fileURLToPathBuffer, pathToFileURL as pagePathToFileURL, URLPattern, urlToHttpOptions } from '../url.js'
import url from '../url.js'
import { asLinuxHost } from '../../tests/support/linux-host.js'

/**
 * Node's own function, answering as Node on Linux: the file URL host error names the platform Node started on, which
 * it reads once at start, so a macOS or Windows host's Node says `darwin` or `win32` where Node on Linux says `linux`.
 * Every other answer, and every other word, is the host Node's.
 */
function asNodeOnLinux<F extends (...args: any[]) => unknown> (call: F): F {
  return ((...args: Parameters<F>) => {
    try {
      return call(...args)
    } catch (error) {
      const caught = error as Error & { code?: string }
      if (caught.code === 'ERR_INVALID_FILE_URL_HOST' && process.platform !== 'linux') caught.message = caught.message.replace(` on ${process.platform}`, ' on linux')
      throw error
    }
  }) as F
}
const nodeUrl = {
  ...hostNodeUrl,
  fileURLToPath: asNodeOnLinux(hostNodeUrl.fileURLToPath),
  fileURLToPathBuffer: asNodeOnLinux(hostNodeUrl.fileURLToPathBuffer),
  // A relative or drive-relative path resolves against the working directory, read at each call: both sides read it as
  // a Linux machine has it (tests/support/linux-host.ts).
  pathToFileURL: ((path, options) => asLinuxHost(() => hostNodeUrl.pathToFileURL(path, options))) as typeof hostNodeUrl.pathToFileURL
}
const pathToFileURL: typeof pagePathToFileURL = (path, options) => asLinuxHost(() => pagePathToFileURL(path, options))

type Windows = boolean | undefined
const WINDOWS_VALUES: Windows[] = [undefined, true, false]

/** What a call did: its answer in a form `toEqual` compares, or the error's constructor, code, message and own keys. */
function outcome (call: () => unknown): unknown {
  try {
    const value = call()
    if (value instanceof URL) return { href: value.href }
    if (value instanceof Uint8Array) return { bytes: [...value] }
    return { value }
  } catch (error) {
    const caught = error as Error & { code?: string, input?: unknown }
    const input = caught.input instanceof URL ? caught.input.href : caught.input
    return { error: caught.constructor.name, name: caught.name, code: caught.code, message: caught.message, keys: Object.keys(caught).sort(), input }
  }
}

const withWindows = (windows: Windows): { windows?: boolean } => (windows === undefined ? {} : { windows })
/** The options Node is given for the same call: the platform a missing `windows` stands for is written out. */
const forNode = (options: unknown): object => ({ windows: (options as { windows?: unknown } | null | undefined)?.windows ?? false })

describe('url.fileURLToPath', () => {
  const urls = [
    // Node's test-url-fileurltopath.js.
    'file:///C:/path/', 'file:///C:/path/to/file.txt', 'file:///C:/path/to/%20file.txt', 'file:///C:/dir/%ED%95%9C%EA%B8%80.txt',
    'file://nas/foo.txt', 'file://localhost/foo.txt', 'file:///C:/a%2Fb', 'file:///C:/a%5Cb', 'file:///a%2Fb', 'file:///a%5Cb',
    'file:///C|/path', 'file://Nas/foo.txt', 'file:///foo.txt', 'file:///foo/bar%20baz', 'file:///foo/ba r', 'file:///a%2F',
    // Drive letters in both cases, relative and absolute, and what is not a drive.
    'file:///c:/x', 'file:///C:', 'file:///C:/', 'file:///1:/x', 'file:///CC:/x', 'file:///C/x', 'file:///x', 'file:///',
    // Hosts.
    'file://host/share/x', 'file://xn--nxasmq6b/share/x', 'file://xn--mnchen-3ya/a', 'file://LOCALHOST/x', 'file://[::1]/a', 'file://1.2.3.4/a', 'file:////server/share/x',
    // The path.
    'file:///tmp/a%20b', 'file:///tmp/a b', 'file:///a?b=1', 'file:///a#h', 'file:///a/../b', 'file:///a/./b', 'file:///a//b', 'file:///a%', 'file:///a%zz',
    'file:///a%e2%82%ac', 'file:///a%ff', 'file:///%E4%BD%A0', 'file:///a%25b', 'file:///a%0Ab', 'file:///\u00e9', 'file:///a\\b',
    // Not a file URL, and not a URL.
    'https://example.com/a', 'nonsense', '', 'file:', 'FILE:///x', 'file:x', 'data:text/plain,hi'
  ]
  const optionValues: unknown[] = [undefined, {}, { windows: true }, { windows: false }, { windows: undefined }, { windows: null }, { windows: 0 }, { windows: 1 }, null, 'x', 7]

  it.each(urls)('%s answers as Node does, for every value of windows', (input) => {
    for (const options of optionValues) {
      expect(outcome(() => fileURLToPath(input, options as never)), `options ${JSON.stringify(options)}`)
        .toEqual(outcome(() => nodeUrl.fileURLToPath(input, forNode(options) as never)))
    }
  })

  it('takes a URL object as it takes its string', () => {
    for (const input of urls) {
      if (!URL.canParse(input)) continue
      for (const windows of WINDOWS_VALUES) {
        expect(outcome(() => fileURLToPath(new URL(input), withWindows(windows)))).toEqual(outcome(() => nodeUrl.fileURLToPath(new URL(input), forNode(withWindows(windows)))))
      }
    }
  })

  const notUrls: unknown[] = [
    undefined, null, 1, true, {}, [], Symbol('x'), 10n, () => 1, new Uint8Array(3), new Date(0), legacyParse('file:///a'), legacyParse('/a'),
    { href: 'file:///a', protocol: 'file:', pathname: '/a', hostname: '' }, { href: 'file:///a', protocol: 'file:', pathname: '/a', hostname: 'localhost' },
    { href: 'file:///C:/a', protocol: 'file:', pathname: '/C:/a', hostname: '' }, { href: 'https://a/', protocol: 'https:', pathname: '/', hostname: 'a' },
    { href: 'file:///a', protocol: '', pathname: '/a', hostname: '' }, { protocol: 'file:', pathname: '/a', hostname: '' }
  ]

  it('refuses what is neither a string nor a URL as Node does, and a URL-shaped object it reads like a URL', () => {
    for (const input of notUrls) {
      for (const windows of WINDOWS_VALUES) {
        expect(outcome(() => fileURLToPath(input as never, withWindows(windows)))).toEqual(outcome(() => nodeUrl.fileURLToPath(input as never, forNode(withWindows(windows)))))
      }
    }
  })

  it('answers a Windows path to a drive and a UNC path to a server, and refuses an encoded separator', () => {
    expect(fileURLToPath('file:///C:/path/to/%20file.txt', { windows: true })).toBe('C:\\path\\to\\ file.txt')
    expect(fileURLToPath('file://nas/foo.txt', { windows: true })).toBe('\\\\nas\\foo.txt')
    expect(fileURLToPath('file://xn--nxasmq6b/share/x', { windows: true })).toBe('\\\\\u03b2\u03cc\u03bb\u03bf\u03c3\\share\\x')
    expect(() => fileURLToPath('file:///C:/a%5Cb', { windows: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_FILE_URL_PATH' }))
    expect(fileURLToPath('file:///a%5Cb', { windows: false })).toBe('/a\\b')
    expect(() => fileURLToPath('file://nas/foo.txt', { windows: false })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_FILE_URL_HOST', message: 'File URL host must be "localhost" or empty on linux' }))
  })

  it('takes the platform an app\'s process names, which is linux whatever the host, for a call with no windows', () => {
    expect(fileURLToPath('file:///C:/x/y')).toBe('/C:/x/y')
    expect(fileURLToPath('file:///C:/x/y', { windows: true })).toBe('C:\\x\\y')
    expect(() => fileURLToPath('file://nas/x')).toThrow(expect.objectContaining({ message: 'File URL host must be "localhost" or empty on linux' }))
  })

  it('is the function url.default carries', () => {
    expect(url.fileURLToPath).toBe(fileURLToPath)
    expect(url.fileURLToPathBuffer).toBe(fileURLToPathBuffer)
    expect(url.pathToFileURL).toBe(pagePathToFileURL)
    expect(url.urlToHttpOptions).toBe(urlToHttpOptions)
    expect(url.URLPattern).toBe(URLPattern)
  })
})

/** A `URL` that keeps `localhost` as the host of a `file:` URL, as Chromium's parser does, where ada reads it as an empty host. */
function urlKeepingLocalhost (Real: typeof URL): typeof URL {
  return class extends Real {
    #local: boolean
    constructor (input: string | URL, base?: string | URL) {
      super(input, base)
      this.#local = /^file:\/\/localhost(?=[/?#\\]|$)/i.test(String(input))
    }

    override get hostname (): string { return this.#local ? 'localhost' : super.hostname }
  }
}

describe('the host localhost of a file URL', () => {
  const RealUrl = globalThis.URL
  afterEach(() => { vi.unstubAllGlobals() })
  const inputs = ['file://localhost/x', 'file://LOCALHOST/x', 'file://localhost/a%20b', 'file://localhost/', 'file://localhost', 'file://localhost/C:/x', 'file://localhost/a%2Fb']
  const nodeAnswer = (buffer: boolean, input: string, windows: Windows): unknown =>
    outcome(() => (buffer ? nodeUrl.fileURLToPathBuffer : nodeUrl.fileURLToPath)(input, forNode(withWindows(windows)) as never))
  const shimAnswer = (buffer: boolean, input: string, windows: Windows): unknown =>
    outcome(() => (buffer ? fileURLToPathBuffer : fileURLToPath)(input, withWindows(windows)))

  it.each(inputs)('%s is read as an empty host from a string, as Node reads it, where the parser keeps localhost', (input) => {
    for (const buffer of [false, true]) {
      for (const windows of WINDOWS_VALUES) {
        const node = nodeAnswer(buffer, input, windows)
        vi.stubGlobal('URL', urlKeepingLocalhost(RealUrl))
        expect(new URL(input).hostname).toBe('localhost')
        expect(shimAnswer(buffer, input, windows), `buffer ${String(buffer)} windows ${String(windows)}`).toEqual(node)
        vi.unstubAllGlobals()
      }
    }
  })

  it('is read as an empty host from a URL object of the engine, and from one whose hostname is localhost in any case', () => {
    for (const hostname of ['localhost', 'LocalHost', 'LOCALHOST']) {
      const real = new URL('file://localhost/a%20b')
      const object = Object.create(URL.prototype, {
        href: { value: real.href }, protocol: { value: 'file:' }, hostname: { value: hostname }, pathname: { value: real.pathname }
      }) as URL
      for (const windows of WINDOWS_VALUES) {
        expect(outcome(() => fileURLToPath(object, withWindows(windows))), `${hostname} windows ${String(windows)}`).toEqual(outcome(() => nodeUrl.fileURLToPath(real, forNode(withWindows(windows)) as never)))
        expect(outcome(() => fileURLToPathBuffer(object, withWindows(windows))), `${hostname} buffer windows ${String(windows)}`).toEqual(outcome(() => nodeUrl.fileURLToPathBuffer(real, forNode(withWindows(windows)) as never)))
      }
    }
  })

  it('stays a host for an object that only looks like a URL, as Node reads it', () => {
    const like = { href: 'file:///x', protocol: 'file:', hostname: 'localhost', pathname: '/x' }
    for (const windows of WINDOWS_VALUES) {
      expect(outcome(() => fileURLToPath(like as never, withWindows(windows)))).toEqual(outcome(() => nodeUrl.fileURLToPath(like as never, forNode(withWindows(windows)) as never)))
    }
    expect(() => fileURLToPath(like as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_FILE_URL_HOST' }))
    expect(fileURLToPath(like as never, { windows: true })).toBe('\\\\localhost\\x')
  })
})

describe('url.fileURLToPathBuffer', () => {
  const urls = [
    'file:///tmp/x', 'file:///tmp/a%20b', 'file:///tmp/a%2Fb', 'file:///a%5Cb', 'file:///a%', 'file:///a%zz%', 'file:///a%e2%82%ac', 'file:///a%ff%fe', 'file:///%E4%BD%A0',
    'file:///C:/path/to/%20file.txt', 'file:///C:/a%5Cb', 'file:///C:/a%2Fb/%ff', 'file:///C:/', 'file:///a/b', 'file://nas/foo.txt', 'file://xn--nxasmq6b/share/x',
    'file://host/a', 'file://localhost/a', 'file:///\u00e9', 'file:///a%25b', 'https://a/b', 'nonsense'
  ]

  it.each(urls)('%s answers as Node does, for every value of windows', (input) => {
    for (const windows of WINDOWS_VALUES) {
      expect(outcome(() => fileURLToPathBuffer(input, withWindows(windows))), `windows ${String(windows)}`).toEqual(outcome(() => nodeUrl.fileURLToPathBuffer(input, forNode(withWindows(windows)) as never)))
    }
  })

  it('refuses what is neither a string nor a URL as Node does', () => {
    for (const input of [undefined, null, 1, {}, [], legacyParse('file:///a')]) {
      expect(outcome(() => fileURLToPathBuffer(input as never))).toEqual(outcome(() => nodeUrl.fileURLToPathBuffer(input as never, { windows: false })))
    }
  })

  it('returns a Buffer of this package, holding bytes a string cannot', () => {
    const bytes = fileURLToPathBuffer('file:///a%ff%fe%2Fb')
    expect(bytes).toBeInstanceOf(ShimBuffer)
    expect([...bytes]).toEqual([0x2f, 0x61, 0xff, 0xfe, 0x2f, 0x62])
    expect(fileURLToPathBuffer('file:///C:/a%5Cb', { windows: true }).toString()).toBe('C:\\a\\b')
    expect(fileURLToPathBuffer('file:///C:/a%5Cb', { windows: true })).toBeInstanceOf(ShimBuffer)
  })
})

describe('url.pathToFileURL', () => {
  const paths = [
    // Node's test-url-pathtofileurl.js.
    '/foo', '/foo bar', '/foo//bar', '/foo\\bar', '/foo/bar#1', '/foo/bar?1', '/foo/bar%1', '/foo/bar\n', '/foo/bar\r', '/foo/bar\t', '/foo/bar\\baz', '/\u20ac',
    '/foo/\ud83d\ude00', '/foo/\u00e9', '/foo\u001f', '/foo\u007f', '/%', '/foo/%%', '/%25', '/foo\u0000bar', '/foo~bar', '/foo[bar]', '/foo^bar', '/foo|bar', '/foo"bar',
    'C:\\foo', 'C:\\foo bar', 'C:\\foo\\bar', 'C:\\foo\\bar#', 'C:\\foo\\bar?', 'C:\\foo\\bar%', 'C:\\foo\\\u00e9', 'C:/foo/bar/', 'c:\\foo',
    '\\\\nas\\share\\foo', '\\\\nas\\share\\foo bar', '\\\\nas\\share\\foo#bar', '\\\\nas\\share\\foo?bar', '\\\\nas\\share\\foo%bar', '\\\\nas\\share\\\u00e9', '\\\\m\u00fcnchen\\share\\x',
    '\\\\?\\UNC\\nas\\share\\foo', '\\\\?\\C:\\foo', '\\\\.\\C:\\foo', '\\\\nas', '\\\\nas\\', '\\\\', '\\\\\\foo', '\\\\NAS\\Share',
    // Trailing slashes, dots, the working directory and relative paths.
    '/tmp/', '/tmp', '/tmp//', '/tmp/.', '/tmp/..', '/', '//', '///x', '/a/../b', '/a/./b', '/a//b/', '', '.', './x', '../x', 'x', 'x/', 'x\\y', 'x\\', '.\\x\\', '\\a\\b', '/a\\b\\',
    'C:', 'C:\\', 'C:\\foo\\', 'C:foo', '//server/share', '/a\u2028b', '/a\ud800b', '/\udc00', "/it's", '/a{b}c<d>e`f', '/a b/c d/', '/\u00e9/'
  ]

  it.each(paths)('%j answers as Node does, for every value of windows', (path) => {
    for (const windows of WINDOWS_VALUES) {
      expect(outcome(() => pathToFileURL(path, withWindows(windows))), `windows ${String(windows)}`).toEqual(outcome(() => nodeUrl.pathToFileURL(path, forNode(withWindows(windows)))))
    }
  })

  it('refuses a path that is not a string, and reads odd options as Node does', () => {
    for (const path of [undefined, null, 1, {}, [], ['a'], Symbol.iterator, () => 1]) {
      expect(outcome(() => pathToFileURL(path as never))).toEqual(outcome(() => nodeUrl.pathToFileURL(path as never, { windows: false })))
    }
    for (const options of [null, 'x', 7, { windows: null }, { windows: 0 }, { windows: 'yes' }]) {
      expect(outcome(() => pathToFileURL('C:\\a b', options as never))).toEqual(outcome(() => nodeUrl.pathToFileURL('C:\\a b', forNode(options) as never)))
    }
  })

  it('names a UNC path with nothing after the server, and one with no server, as Node does', () => {
    expect(() => pathToFileURL('\\\\nas', { windows: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE', message: "The argument 'path' Missing UNC resource path. Received '\\\\\\\\nas'" }))
    expect(() => pathToFileURL('\\\\\\foo', { windows: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE', message: "The argument 'path' Empty UNC servername. Received '\\\\\\\\\\\\foo'" }))
    const long = `\\\\${'n'.repeat(200)}`
    expect(outcome(() => pathToFileURL(long, { windows: true }))).toEqual(outcome(() => nodeUrl.pathToFileURL(long, { windows: true })))
    const multiline = `\\\\${'n'.repeat(40)}\n${'m'.repeat(60)}`
    expect(outcome(() => pathToFileURL(multiline, { windows: true }))).toEqual(outcome(() => nodeUrl.pathToFileURL(multiline, { windows: true })))
  })

  it('keeps the trailing slash, which the old answer dropped', () => {
    expect(pathToFileURL('/tmp/').href).toBe('file:///tmp/')
    expect(pathToFileURL('/tmp').href).toBe('file:///tmp')
    expect(pathToFileURL('C:\\a\\', { windows: true }).href).toBe('file:///C:/a/')
  })

  it('resolves a relative path against process.cwd() and gives the same URL on a round trip', () => {
    expect(pathToFileURL('x/y').href).toBe(nodeUrl.pathToFileURL('x/y', { windows: false }).href)
    for (const path of ['/orivon/app/a b.txt', '/x/%/y#?', '/a\\b', '/\u00e9\u20ac']) {
      expect(fileURLToPath(pathToFileURL(path))).toBe(path)
      expect(fileURLToPath(pathToFileURL(path).href)).toBe(path)
    }
    for (const path of ['C:\\a b\\c#d?e%f', '\\\\nas\\share\\x y', 'C:\\\u00e9']) {
      expect(fileURLToPath(pathToFileURL(path, { windows: true }), { windows: true })).toBe(path)
    }
  })
})

/** A `URL` that refuses `file://C:/x`, `file://c:/x` and `file://C:` as Chromium's parser does, and parses everything else as the real one. */
function urlRefusingDriveHost (Real: typeof URL): typeof URL {
  return class extends Real {
    constructor (input: string | URL, base?: string | URL) {
      if (/^file:\/\/[a-z]:(?:[/\\?#]|$)/i.test(String(input))) throw new TypeError('Invalid URL')
      super(input, base)
    }
  }
}

describe('url.pathToFileURL where the URL parser refuses a drive letter after file://', () => {
  const RealUrl = globalThis.URL
  afterEach(() => { vi.unstubAllGlobals() })

  it.each(['C:\\foo\\', 'c:/x', 'D:\\a\\..\\..\\b', 'C:', 'C:\\', 'C:foo', 'z:\\dir with space\\f#.txt', 'C:\\\u00e9', 'C:/foo/bar/'])('%j is the URL Node makes of it', (path) => {
    vi.stubGlobal('URL', urlRefusingDriveHost(RealUrl))
    expect(() => new URL('file://C:/x')).toThrow(TypeError)
    expect(pathToFileURL(path, { windows: true }).href).toBe(nodeUrl.pathToFileURL(path, { windows: true }).href)
  })

  it('still reads a UNC path and a POSIX path as before', () => {
    vi.stubGlobal('URL', urlRefusingDriveHost(RealUrl))
    for (const [path, windows] of [['\\\\nas\\share\\x', true], ['/tmp/a b', false], ['/c:/x', false], ['\\\\?\\C:\\foo', true]] as const) {
      expect(pathToFileURL(path, { windows }).href).toBe(nodeUrl.pathToFileURL(path, { windows }).href)
    }
  })
})

describe("the inputs and answers of Node's own tests of the two conversions", () => {
  // test-url-fileurltopath.js and test-url-pathtofileurl.js at v24.11.1, each case a path and the file URL it names.
  const WINDOWS_CASES: Array<[string, string]> = [
    ['C:\\foo', 'file:///C:/foo'], ['C:\\FOO', 'file:///C:/FOO'], ['C:\\dir\\foo', 'file:///C:/dir/foo'], ['C:\\dir\\', 'file:///C:/dir/'], ['C:\\foo.mjs', 'file:///C:/foo.mjs'],
    ['C:\\foo bar', 'file:///C:/foo%20bar'], ['C:\\foo?bar', 'file:///C:/foo%3Fbar'], ['C:\\foo#bar', 'file:///C:/foo%23bar'], ['C:\\foo&bar', 'file:///C:/foo&bar'],
    ['C:\\foo=bar', 'file:///C:/foo=bar'], ['C:\\foo:bar', 'file:///C:/foo:bar'], ['C:\\foo;bar', 'file:///C:/foo;bar'], ['C:\\foo%bar', 'file:///C:/foo%25bar'],
    ['C:\\foo\\bar', 'file:///C:/foo/bar'], ['C:\\foo\bbar', 'file:///C:/foo%08bar'], ['C:\\foo\tbar', 'file:///C:/foo%09bar'], ['C:\\foo\nbar', 'file:///C:/foo%0Abar'],
    ['C:\\foo\rbar', 'file:///C:/foo%0Dbar'], ['C:\\f\u00f3\u00f3b\u00e0r', 'file:///C:/f%C3%B3%C3%B3b%C3%A0r'], ['C:\\\u20ac', 'file:///C:/%E2%82%AC'],
    ['C:\\\ud83d\ude80', 'file:///C:/%F0%9F%9A%80'], ['\\\\nas\\My Docs\\File.doc', 'file://nas/My%20Docs/File.doc']
  ]
  const POSIX_CASES: Array<[string, string]> = [
    ['/foo', 'file:///foo'], ['/FOO', 'file:///FOO'], ['/dir/foo', 'file:///dir/foo'], ['/dir/', 'file:///dir/'], ['/foo.mjs', 'file:///foo.mjs'], ['/foo bar', 'file:///foo%20bar'],
    ['/foo?bar', 'file:///foo%3Fbar'], ['/foo#bar', 'file:///foo%23bar'], ['/foo&bar', 'file:///foo&bar'], ['/foo=bar', 'file:///foo=bar'], ['/foo:bar', 'file:///foo:bar'],
    ['/foo;bar', 'file:///foo;bar'], ['/foo%bar', 'file:///foo%25bar'], ['/foo\\bar', 'file:///foo%5Cbar'], ['/foo\bbar', 'file:///foo%08bar'], ['/foo\tbar', 'file:///foo%09bar'],
    ['/foo\nbar', 'file:///foo%0Abar'], ['/foo\rbar', 'file:///foo%0Dbar'], ['/f\u00f3\u00f3b\u00e0r', 'file:///f%C3%B3%C3%B3b%C3%A0r'], ['/\u20ac', 'file:///%E2%82%AC'],
    ['/\ud83d\ude80', 'file:///%F0%9F%9A%80'], ['/foo\r\n\t<>"#%{}|^[\\~]`?bar', 'file:///foo%0D%0A%09%3C%3E%22%23%25%7B%7D%7C%5E%5B%5C%7E%5D%60%3Fbar'],
    ['/\ud83c\udf03', 'file:///%F0%9F%8C%83']
  ]

  it.each(WINDOWS_CASES)('Windows path %j and %s', (path, fileURL) => {
    expect(pathToFileURL(path, { windows: true }).href).toBe(fileURL)
    expect(fileURLToPath(fileURL, { windows: true })).toBe(path)
    expect(fileURLToPath(new URL(fileURL), { windows: true })).toBe(path)
  })

  it.each(POSIX_CASES)('POSIX path %j and %s', (path, fileURL) => {
    expect(pathToFileURL(path, { windows: false }).href).toBe(fileURL)
    expect(pathToFileURL(path).href).toBe(fileURL)
    expect(fileURLToPath(fileURL, { windows: false })).toBe(path)
    expect(fileURLToPath(new URL(fileURL))).toBe(path)
    expect(fileURLToPath(new URL(fileURL), null as never)).toBe(path)
  })

  it('also reads the two extended Windows forms, and keeps a trailing backslash a character on POSIX', () => {
    expect(pathToFileURL('\\\\?\\C:\\path\\to\\file.txt', { windows: true }).href).toBe('file:///C:/path/to/file.txt')
    expect(pathToFileURL('\\\\?\\UNC\\server\\share\\folder\\file.txt', { windows: true }).href).toBe('file://server/share/folder/file.txt')
    expect(pathToFileURL('test\\').href.endsWith('%5C')).toBe(true)
    expect(pathToFileURL('test/').href.endsWith('/')).toBe(true)
    expect(pathToFileURL('\\\\nas\\share\\path.txt').href).toMatch(/file:\/\/.+%5C%5Cnas%5Cshare%5Cpath\.txt$/)
    expect(pathToFileURL('test/%').href).toContain('%25')
  })

  it('names a UNC path missing its server, or its share, on Windows', () => {
    expect(() => pathToFileURL('\\\\\\no-server', { windows: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    expect(() => pathToFileURL('\\\\host', { windows: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }))
    expect(() => pathToFileURL(['\\\\', { [Symbol.toPrimitive]: () => 'blep\\blop' }] as never, { windows: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => pathToFileURL({ [Symbol.toPrimitive]: () => '\\\\blep\\blop' } as never, { windows: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })

  it('refuses a path that is not a primitive string, whatever it converts to', () => {
    for (const badPath of [undefined, null, true, 42, 42n, Symbol('42'), Number.NaN, {}, [], () => {}, Promise.resolve('foo'), new Date(), new String('notPrimitive'), { toString: () => 'amObject' }, { [Symbol.toPrimitive]: () => 'amObject' }]) {
      expect(() => pathToFileURL(badPath as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    }
    for (const bad of [null, undefined, 1, {}, true]) expect(() => fileURLToPath(bad as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })

  it('answers a path of every 16-bit unit as Node does, and writes each as its escape', () => {
    const path = `/${Array.from({ length: 0x7fff }, (_, i) => String.fromCharCode(i)).join('')}`
    const ours = pathToFileURL(path, { windows: false }).href
    expect(ours).toBe(nodeUrl.pathToFileURL(path, { windows: false }).href)
    expect(ours.startsWith(`file:///${Array.from({ length: 0x21 }, (_, i) => `%${i.toString(16).toUpperCase().padStart(2, '0')}`).join('')}!%22%23$%25&'()*+,-./0123456789:;%3C=%3E%3F@`)).toBe(true)
  })
})

describe('the host of a UNC path', () => {
  const HOSTS = [
    'xn--nxasmq6b', 'xn--mnchen-3ya', 'xn--bcher-kva', 'xn--e1afmkfd.xn--p1ai', 'EXAMPLE.xn--p1ai', 'xn--ls8h', 'xn--n3h', 'xn--a-ecp.ru', 'a.xn--zckzah', 'xn--gckr3f0f',
    'xn--fsqu00a.xn--0zwm56d', 'xn--hxajbheg2az3al.xn--jxalpdlp', 'xn--caf-dma', 'xn--zca', 'xn--mgbh0fb', 'xn--vermgensberatung-pwb', 'xn--', 'xn--a', 'xn--zzz', 'xn---',
    'm\u00fcnchen', 'b\u00fccher.example', '\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444', '\u4f8b\u3048.\u30c6\u30b9\u30c8', '\u2603', '\ud83d\udca9', '\u03b2\u03cc\u03bb\u03bf\u03c2', 'caf\u00e9',
    '\u0645\u062b\u0627\u0644', '\ud55c\uad6d', 'T\u00c9ST', '\uff41\uff42\uff43', 'a.b.c', 'LOCALHOST', 'localhost', '1.2.3.4', '[::1]', '0x7f.1'
  ]

  it('is decoded to Unicode as Node decodes it, and a name the parser refuses is refused as Node refuses it', () => {
    for (const host of HOSTS) {
      const href = `file://${host}/share/x`
      for (const input of [href, `file://${host}/`]) {
        expect(outcome(() => fileURLToPath(input, { windows: true })), input).toEqual(outcome(() => nodeUrl.fileURLToPath(input, { windows: true })))
        expect(outcome(() => fileURLToPathBuffer(input, { windows: true })), input).toEqual(outcome(() => nodeUrl.fileURLToPathBuffer(input, { windows: true })))
      }
    }
  })

  it('is shown as domainToUnicode shows it for an object that only looks like a URL: mapped, lower-cased, and empty when the parser refuses it', () => {
    for (const hostname of ['XN--MNCHEN-3YA', 'M\u00fcnchen', 'a b', 'xn--google-', 'EXAMPLE.COM', 'xn--a', 'a\u00a0b', '\uff21\uff22\uff23', 'localhost', '1.2.3.4', '[::1]']) {
      const like = { href: `file://${hostname}/s`, protocol: 'file:', hostname, pathname: '/s' }
      expect(outcome(() => fileURLToPath(like as never, { windows: true })), hostname).toEqual(outcome(() => nodeUrl.fileURLToPath(like as never, { windows: true })))
      expect(outcome(() => fileURLToPathBuffer(like as never, { windows: true })), `${hostname} as bytes`).toEqual(outcome(() => nodeUrl.fileURLToPathBuffer(like as never, { windows: true })))
    }
    expect(fileURLToPath({ href: 'file://XN--MNCHEN-3YA/s', protocol: 'file:', hostname: 'XN--MNCHEN-3YA', pathname: '/s' } as never, { windows: true })).toBe('\\\\m\u00fcnchen\\s')
    expect(fileURLToPath({ href: 'file://xn--google-/s', protocol: 'file:', hostname: 'xn--google-', pathname: '/s' } as never, { windows: true })).toBe('\\\\\\s')
  })

  it('round-trips an internationalised server through pathToFileURL and back', () => {
    for (const host of ['m\u00fcnchen', '\u043f\u0440\u0438\u043c\u0435\u0440', '\u4f8b\u3048']) {
      const path = `\\\\${host}\\share\\x`
      expect(fileURLToPath(pathToFileURL(path, { windows: true }), { windows: true })).toBe(path)
    }
  })
})

describe('the conversions on generated inputs', () => {
  /** A small deterministic generator (mulberry32), so a failure names the same input every run. */
  function random (seed: number): () => number {
    let state = seed
    return () => {
      state = (state + 0x6d2b79f5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const pick = <T>(next: () => number, from: readonly T[]): T => from[Math.floor(next() * from.length)] as T

  const PATH_PARTS = [
    '/', '/', '/', '\\', '\\', 'a', 'b', 'dir', ' ', '%', '%2f', '%5C', '%41', '#', '?', '.', '..', ':', 'C', 'c:', '\u00e9', '\u20ac', '\ud83d\ude00', '\ud800', '\n', '\t', '\r',
    '~', '[', ']', '^', '|', '"', "'", '{', '}', '<', '>', '`', '\0', '\x7f', '\x01', '\\\\', '\\\\?\\', 'UNC', 'srv', '\u00fc'
  ]

  it('pathToFileURL answers as Node does for 1500 generated paths under every value of windows', () => {
    const next = random(20241219)
    for (let n = 0; n < 1500; n++) {
      let path = ''
      for (let parts = 1 + Math.floor(next() * 7); parts > 0; parts--) path += pick(next, PATH_PARTS)
      // Node aborts the whole process for a UNC path whose host the URL parser refuses, so those paths are left to the next test.
      const unc = path.startsWith('\\\\') || nodePath.win32.resolve(path).startsWith('\\\\')
      for (const windows of WINDOWS_VALUES) {
        if (windows === true && unc) continue
        expect(outcome(() => pathToFileURL(path, withWindows(windows))), `${JSON.stringify(path)} windows ${String(windows)}`).toEqual(outcome(() => nodeUrl.pathToFileURL(path, forNode(withWindows(windows)))))
      }
    }
  })

  it('pathToFileURL answers as Node does for generated UNC paths whose host the parser accepts', () => {
    const next = random(77)
    const hosts = ['srv', 'SRV', 'nas.local', 'xn--nxasmq6b', 'm\u00fcnchen', '1.2.3.4', '[::1]', 'a-b', '?', '.', 'localhost', 'LocalHost', 'a?b', 'a#b', 'a/b']
    const rests = ['', '\\', '\\share', '\\share\\', '\\share\\x y', '\\share\\\u00e9#?%', '\\share\\..\\x', '\\share\\a\\b\\', '\\\\']
    for (let n = 0; n < 300; n++) {
      const path = `${pick(next, ['\\\\', '\\\\?\\UNC\\'])}${pick(next, hosts)}${pick(next, rests)}`
      expect(outcome(() => pathToFileURL(path, { windows: true })), JSON.stringify(path)).toEqual(outcome(() => nodeUrl.pathToFileURL(path, { windows: true })))
    }
  })

  it('pathToFileURL throws where Node aborts the process: a UNC host the URL parser refuses', () => {
    expect(() => pathToFileURL('\\\\sr v\\share', { windows: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_URL', input: '\\\\sr v\\share' }))
    expect(() => pathToFileURL('\\\\a<b\\share', { windows: true })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_URL' }))
  })

  it('fileURLToPath and fileURLToPathBuffer answer as Node does for 1500 generated file URLs under every value of windows', () => {
    const next = random(1219)
    const hosts = ['', '', '', 'localhost', 'srv', 'xn--nxasmq6b', 'HOST', '[::1]', '1.2.3.4']
    const segments = ['a', 'b', 'C:', 'c|', '%20', '%2f', '%2F', '%5c', '%5C', '%41', '%ff', '%e2%82%ac', '%', '%z', '%zz', 'a b', '\u00e9', '..', '.', '', '?q', '#h', 'x%2', '%0a']
    for (let n = 0; n < 1500; n++) {
      let href = `file://${pick(next, hosts)}`
      for (let parts = Math.floor(next() * 5); parts >= 0; parts--) href += `/${pick(next, segments)}`
      for (const windows of WINDOWS_VALUES) {
        expect(outcome(() => fileURLToPath(href, withWindows(windows))), `${href} windows ${String(windows)}`).toEqual(outcome(() => nodeUrl.fileURLToPath(href, forNode(withWindows(windows)) as never)))
        expect(outcome(() => fileURLToPathBuffer(href, withWindows(windows))), `${href} buffer windows ${String(windows)}`).toEqual(outcome(() => nodeUrl.fileURLToPathBuffer(href, forNode(withWindows(windows)) as never)))
      }
    }
  })
})

describe('url.urlToHttpOptions', () => {
  const withOwn = (input: string, extra: Record<string, unknown>): URL => Object.assign(new URL(input), extra)
  const sources: Array<[string, unknown]> = [
    ['a URL with everything', new URL('https://us%40er:p%3Aw@[::1]:8080/p/a?x=1#h')],
    ['a URL with no port', new URL('http://a.test')],
    ['a URL with a user and no password', new URL('http://u@a.test')],
    ['a URL with a password and no user', new URL('http://:p@a.test')],
    ['a URL with a default port', new URL('https://a.test:443/x')],
    ['an IPv4 host', new URL('http://1.2.3.4:81/')],
    ['a file URL', new URL('file:///a/b')],
    ['a URL with only a hash', new URL('http://a/#x')],
    ['a URL with an own property', withOwn('http://a.test/x', { agent: 'A', extra: 1 })],
    ['a URL with an own property that is one of the options', withOwn('http://a.test/x', { pathname: 'own', hostname: 'q', path: 'p' })],
    ['a plain object', { hostname: '[::1]', pathname: '/a', search: '?b', port: '81', username: 'u', password: '', protocol: 'http:', hash: '#h', href: 'x', extra: 1 }],
    ['an empty object', {}],
    ['an empty array', []],
    ['a function', Object.assign(() => 1, { hostname: 'f' })],
    ['an object with a bad escape in the user', { username: '%zz', password: '' }],
    ['an object with a numeric port', { port: 80, hostname: 'x' }],
    ['an object with a falsy pathname', { pathname: 0, search: 0, hostname: '' }],
    ['null', null], ['undefined', undefined], ['a string', 'http://a'], ['a number', 1], ['a symbol', Symbol('x')]
  ]

  it.each(sources)('%s answers as Node does', (_name, input) => {
    expect(outcome(() => urlToHttpOptions(input as never))).toEqual(outcome(() => nodeUrl.urlToHttpOptions(input as never)))
  })

  it('has no prototype, copies the URL\'s own properties first and drops no key Node keeps', () => {
    const options = urlToHttpOptions(withOwn('http://u:p@a.test:81/x?y#z', { agent: 'A' }))
    expect(Object.getPrototypeOf(options)).toBeNull()
    expect(Object.keys(options)).toEqual(Object.keys(nodeUrl.urlToHttpOptions(withOwn('http://u:p@a.test:81/x?y#z', { agent: 'A' }))))
    expect(options).toEqual(expect.objectContaining({ agent: 'A', hostname: 'a.test', port: 81, auth: 'u:p', path: '/x?y' }))
  })

  it('takes the brackets off an IPv6 host and decodes the credentials', () => {
    const options = urlToHttpOptions(new URL('https://us%40er:p%3Aw@[::1]:8080/p/a?x=1#h'))
    expect(options.hostname).toBe('::1')
    expect(options.auth).toBe('us@er:p:w')
    expect(options.port).toBe(8080)
  })
})

describe('url.URLPattern', () => {
  it('is the platform\'s class, so Chromium\'s parser answers where Node\'s is ada\'s', () => {
    expect(URLPattern).toBe(globalThis.URLPattern)
    expect(new URLPattern({ pathname: '/books/:id' }).exec('https://example.com/books/123')?.pathname.groups.id).toBe('123')
    expect(nodeUrl.URLPattern).toBe(globalThis.URLPattern)
  })

  it('is a stand-in that refuses by name in an engine with none', async () => {
    vi.stubGlobal('URLPattern', undefined)
    vi.resetModules()
    try {
      const { URLPattern: standIn } = await import('../url.js')
      expect(typeof standIn).toBe('function')
      expect(() => new standIn({ pathname: '/x' })).toThrow(/url\.URLPattern/)
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })
})
