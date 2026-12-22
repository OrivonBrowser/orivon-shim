// The subpath module targets and the package-backed wrappers: each is the
// same object as the member it names, keeps the package's real members, and
// refuses one it lacks by name when called, never on the read.

import { describe, expect, it } from 'vitest'
import { pageStream } from './support/page-stream.js'
import { PageBuffer } from './support/page-buffer.js'

function refusalOf (call: () => unknown): unknown {
  try { call(); return undefined } catch (error) { return error }
}

describe('subpath targets', () => {
  it('fs/promises is fs.promises, with named members', async () => {
    const fs = await import('../fs/fs.js')
    const fsPromises = await import('../fs/promises.js')
    expect(fsPromises.default).toBe(fs.promises)
    expect(fsPromises.readFile).toBe(fs.promises.readFile)
  })

  it('util/types is util.types, with named members', async () => {
    const util = await import('../polyfills/util.js')
    const types = await import('../polyfills/util-types.js')
    expect(types.default).toBe(util.types)
    expect(types.isPromise(Promise.resolve())).toBe(true)
  })

  it('dns/promises is dns.promises', async () => {
    const dns = await import('../net/dns.js')
    const dnsPromises = await import('../net/dns-promises.js')
    expect(dnsPromises.default).toBe(dns.promises)
    expect(typeof dnsPromises.lookup).toBe('function')
  })

  it('path/posix is path itself', async () => {
    const path = await import('../polyfills/path.js')
    expect(path.posix).toBe(path.default)
    expect(path.default.posix).toBe(path.default)
  })

  it('stream/promises pipeline and finished settle as promises', async () => {
    const { pipeline, finished } = await import('../polyfills/stream-promises.js')
    const seen: string[] = []
    const source = pageStream.Readable.from(['a', 'b'])
    const sink = new pageStream.Writable({ write (chunk: unknown, _encoding, callback) { seen.push(String(chunk)); callback() } })
    await pipeline(source, sink)
    expect(seen).toEqual(['a', 'b'])
    // Already finished: it resolves at once, as Node's does.
    await expect(finished(sink)).resolves.toBeUndefined()
    expect((await import('../polyfills/stream-promises.js')).default).toBe(pageStream.promises)
  })
})

describe('package-backed wrappers', () => {
  it('path answers as Node\'s own posix flavour does and has Node\'s own win32 beside it', async () => {
    const path = await import('../polyfills/path.js')
    expect(path.join('/orivon/app', 'a', '..', 'b')).toBe('/orivon/app/b')
    expect(path.default.basename('/x/y.txt', '.txt')).toBe('y')
    const { win32 } = path.default as unknown as { win32: { join: (...parts: string[]) => string } }
    expect(win32.join('C:\\app', 'a', '..', 'b')).toBe('C:\\app\\b')
    expect(path.win32).toBe(win32)
  })

  it('crypto keeps crypto-browserify\'s hashes and adds the platform\'s Web Crypto members', async () => {
    const crypto = await import('../polyfills/crypto.js')
    expect(crypto.createHash('sha1').update('abc').digest('hex')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d')
    expect(crypto.default.createHash).toBe(crypto.createHash)
    expect(crypto.randomUUID()).toMatch(/^[0-9a-f-]{36}$/)
    // The shim's own `Crypto`, with the algorithms the page's lacks.
    expect(crypto.default.webcrypto).toBe(crypto.webcrypto)
    // Every member of Node's crypto is built, so none is a refusing stand-in: path, zlib and buffer below hold that check.
    expect(crypto.default.X509Certificate).toBe(crypto.X509Certificate)
    expect(typeof crypto.X509Certificate).toBe('function')
  })

  it('zlib round-trips gzip, brotli and zstd, and http2 refuses a protocol it does not speak as Node does', async () => {
    const zlib = await import('../polyfills/zlib.js')
    // A string, not a Buffer: under vitest the package runs on Node's own
    // Buffer, which does not recognise the page's.
    expect(String(zlib.gunzipSync(zlib.gzipSync('hello')))).toBe('hello')
    const { brotliCompressSync, brotliDecompressSync } = zlib.default as unknown as { brotliCompressSync: (input: string) => Uint8Array, brotliDecompressSync: (input: Uint8Array) => Uint8Array }
    expect(String(brotliDecompressSync(brotliCompressSync('hello')))).toBe('hello')
    const { zstdCompressSync, zstdDecompressSync } = zlib.default as unknown as { zstdCompressSync: (input: string) => Uint8Array, zstdDecompressSync: (input: Uint8Array) => Uint8Array }
    expect(String(zstdDecompressSync(zstdCompressSync('hello')))).toBe('hello')
    const { connect } = (await import('../polyfills/http2.js')).default as unknown as { connect: (authority: string) => unknown }
    expect(() => connect('ftp://example.org')).toThrow(expect.objectContaining({ code: 'ERR_HTTP2_UNSUPPORTED_PROTOCOL' }))
  })

  it('buffer is the package\'s Buffer, plus the platform\'s atob/btoa/Blob', async () => {
    const buffer = await import('../polyfills/buffer.js')
    // Node's `Buffer` is also callable, so it is a function of its own over the package's prototype.
    expect(buffer.default.Buffer).toBe(buffer.Buffer)
    expect(buffer.Buffer.prototype).toBe(PageBuffer.prototype)
    expect(buffer.atob('aGk=')).toBe('hi')
    const { transcode } = buffer.default as unknown as { transcode: (source: unknown, from: string, to: string) => { toString: (encoding: string) => string } }
    expect(transcode(PageBuffer.from('é'), 'utf8', 'latin1').toString('hex')).toBe('e9')
    expect(refusalOf(() => transcode(PageBuffer.from('é'), 'utf8', 'hex'))).toMatchObject({ code: 'U_ILLEGAL_ARGUMENT_ERROR' })
  })
})
