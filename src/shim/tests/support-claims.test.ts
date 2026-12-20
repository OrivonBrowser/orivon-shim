// The facts behind the rows of support.json that say something a presence check cannot: where a member works but
// not as Node's does, and what close() does with the port. Each case runs the shim's module and, where Node
// answers differently, Node's own `node:` module beside it, so the row is held to a measured difference.
// support-table.test.ts holds every row to the module's shape; the module's own tests hold the rest.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import { connect, createServer as createRealServer, type Server as RealServer } from 'node:net'
import { format as nodeFormat, inspect as nodeInspect, isDeepStrictEqual as nodeIsDeepStrictEqual, types as nodeTypes } from 'node:util'
import { fileURLToPath, pathToFileURL as nodePathToFileURL } from 'node:url'
import nodeAssert from 'node:assert'
import nodeOs from 'node:os'
import nodePath from 'node:path'
import { StringDecoder as NodeStringDecoder } from 'node:string_decoder'
import { setTimeout as nodeSleep } from 'node:timers/promises'
import { randomFillSync as nodeRandomFillSync } from 'node:crypto'
import { constants as nodeBufferConstants } from 'node:buffer'
import { afterEach, describe, expect, it } from 'vitest'
import { createServerFactory } from '../net/server.js'
import { createServer as createHttpServer, kListen } from '../http/server.js'
import { listenViaRealSocket } from './support/real-tcp-listen.js'
import { fetchFrom, rawExchange, stopServers } from './support/http-server-harness.js'
import { pageStream } from './support/page-stream.js'
import { loadSurface } from './support/support-surface.js'

const require = createRequire(import.meta.url)
const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** A loopback port nothing holds now. */
async function freePort (): Promise<number> {
  const probe = createRealServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as { port: number }
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

/** What a promise does in the next 60 ms. */
async function fate (promise: Promise<unknown>): Promise<'resolved' | 'rejected' | 'pending'> {
  return await Promise.race([promise.then(() => 'resolved' as const, () => 'rejected' as const), sleep(60).then(() => 'pending' as const)])
}

const closed: RealServer[] = []
afterEach(async () => {
  await stopServers()
  for (const server of closed.splice(0)) await new Promise<void>((resolve) => { server.close(() => resolve()) })
})

describe('net.Server#close() and the port', () => {
  it('frees the port at once and closes every socket it accepted, so listen, close, listen works', async () => {
    const port = await freePort()
    const create = createServerFactory(listenViaRealSocket())
    const first = create()
    const accepted: unknown[] = []
    first.on('connection', (socket) => accepted.push(socket))
    await new Promise<void>((resolve) => first.listen(port, resolve))

    const client = connect(port, '127.0.0.1')
    await once(client, 'connect')
    while (accepted.length === 0) await sleep(5)
    await new Promise<void>((resolve) => first.close(() => resolve()))
    await once(client, 'close')
    expect(client.destroyed).toBe(true)

    const second = create()
    await new Promise<void>((resolve) => second.listen(port, resolve))
    expect((second.address() as { port: number }).port).toBe(port)
    await new Promise<void>((resolve) => second.close(() => resolve()))
  })

  it("keeps Node's own server open for its accepted sockets, which is the difference the row names", async () => {
    const real = createRealServer()
    closed.push(real)
    await new Promise<void>((resolve) => real.listen(0, '127.0.0.1', resolve))
    // The client's connect can come before the server accepts; a connection still waiting to be accepted when the
    // server closes is reset (macOS does so), and the row is about the sockets it accepted.
    const accepted = once(real, 'connection')
    const client = connect((real.address() as { port: number }).port, '127.0.0.1')
    await once(client, 'connect')
    await accepted
    real.close()
    await sleep(40)
    expect(client.destroyed).toBe(false)
    client.destroy()
  })
})

describe('http.Server#close() and the port', () => {
  /** A server on `port` whose handler answers when `release()` is called. */
  function holding (port: number): { server: ReturnType<typeof createHttpServer>, release: () => void, arrived: Promise<void> } {
    let release = (): void => {}
    let arrive = (): void => {}
    const arrived = new Promise<void>((resolve) => { arrive = resolve })
    const server = createHttpServer({ [kListen]: listenViaRealSocket() }, (_req, res) => {
      arrive()
      release = () => { res.end('done') }
    })
    void port
    return { server, release: () => { release() }, arrived }
  }

  it('with nothing in flight frees the port at once, so listen, close, listen works', async () => {
    const port = await freePort()
    const created = createHttpServer({ [kListen]: listenViaRealSocket() }, (_req, res) => { res.end('ok') })
    await new Promise<void>((resolve) => created.listen(port, resolve))
    expect((await fetchFrom(port, '/')).text).toBe('ok')
    await new Promise<void>((resolve) => created.close(() => resolve()))
    const again = createHttpServer({ [kListen]: listenViaRealSocket() }, (_req, res) => { res.end('again') })
    await new Promise<void>((resolve) => again.listen(port, resolve))
    expect((await fetchFrom(port, '/')).text).toBe('again')
    await new Promise<void>((resolve) => again.close(() => resolve()))
  })

  it('waits for a request in flight: the port keeps accepting and then drops connections until it ends, then it is free', async () => {
    const port = await freePort()
    const { server, release, arrived } = holding(port)
    await new Promise<void>((resolve) => server.listen(port, resolve))
    const reply = fetchFrom(port, '/slow')
    await arrived

    let closedAt = 'not yet'
    server.close(() => { closedAt = 'closed' })
    await sleep(40)
    expect(closedAt).toBe('not yet')

    // The listener is still bound: a new connection is accepted, and then dropped without an answer.
    const dropped = await rawExchange(port, 'GET / HTTP/1.1\r\nHost: x\r\n\r\n', { timeoutMs: 400 })
    expect(dropped.data).toBe('')
    expect(dropped.closed).toBe(true)
    expect(closedAt).toBe('not yet')

    release()
    expect((await reply).text).toBe('done')
    while (closedAt === 'not yet') await sleep(5)

    const again = createHttpServer({ [kListen]: listenViaRealSocket() }, (_req, res) => { res.end('again') })
    await new Promise<void>((resolve) => again.listen(port, resolve))
    expect((await fetchFrom(port, '/')).text).toBe('again')
    await new Promise<void>((resolve) => again.close(() => resolve()))
  })
})

describe('where a member that differed answers as Node does', () => {
  it('path.format adds the dot when ext has none', async () => {
    const shim = await import('../polyfills/path.js')
    expect(nodePath.format({ root: '/', name: 'n', ext: 'txt' })).toBe('/n.txt')
    expect(shim.default.format({ root: '/', name: 'n', ext: 'txt' })).toBe('/n.txt')
    expect(shim.posix.format({ root: '/', name: 'n', ext: 'txt' })).toBe('/n.txt')
  })
})

describe('where a member works but not as Node does', () => {
  // A page build resolves these packages through their `browser` field; Node's own resolution, which this test
  // runs under, takes the Node build. So each is read through the file the field names.
  it('crypto.randomFillSync fills only a Buffer or Uint8Array, in the build a page gets', () => {
    const packageFile = require.resolve('randomfill/package.json')
    const browser = (JSON.parse(readFileSync(packageFile, 'utf8')) as { browser: string }).browser
    const page = require(join(dirname(packageFile), browser)) as { randomFillSync: (view: object) => void }
    expect(() => page.randomFillSync(new Uint32Array(2))).toThrow(/Buffer or Uint8Array/)
    expect(() => nodeRandomFillSync(new Uint32Array(2))).not.toThrow()
  })

  it('crypto.getHashes names an algorithm the page build of createHash refuses', async () => {
    const shim = (await import('../polyfills/crypto.js')).default
    const packageFile = require.resolve('create-hash/package.json')
    const browser = (JSON.parse(readFileSync(packageFile, 'utf8')) as { browser: string }).browser
    const createHash = require(join(dirname(packageFile), browser)) as (name: string) => unknown
    expect(shim.getHashes()).toContain('DSA')
    expect(() => createHash('DSA')).toThrow()
  })

  it('util.inspect and util.format print a settled Promise, a Proxy under showProxy and a Map iterator differently', async () => {
    const shim = await import('../polyfills/util.js')
    const resolved = Promise.resolve(1)
    expect(shim.inspect(resolved)).toBe('Promise { <pending> }')
    expect(shim.format('%s', resolved)).toBe('Promise { <pending> }')
    expect(nodeInspect(resolved)).toBe('Promise { 1 }')
    expect(nodeFormat('%s', resolved)).toBe('Promise { 1 }')
    const proxy = new Proxy({ a: 1 }, {})
    expect(shim.inspect(proxy, { showProxy: true })).toBe('{ a: 1 }')
    expect(nodeInspect(proxy, { showProxy: true })).toBe('Proxy [ { a: 1 }, {} ]')
    expect(shim.inspect(new Map([[1, 2]]).keys())).toBe('[Map Iterator] { <items unknown> }')
    expect(nodeInspect(new Map([[1, 2]]).keys())).toBe('[Map Iterator] { 1 }')
    expect(shim.inspect(new Map([[1, 2]]))).toBe(nodeInspect(new Map([[1, 2]])))
  })

  it('util.isDeepStrictEqual calls two different CryptoKeys equal, and two big typed arrays that differ in a named property, where Node does not', async () => {
    const shim = await import('../polyfills/util.js')
    const generate = async (): Promise<CryptoKey> => await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt']) as CryptoKey
    const [first, second] = [await generate(), await generate()]
    expect(shim.isDeepStrictEqual(first, second)).toBe(true)
    expect(nodeIsDeepStrictEqual(first, second)).toBe(false)
    const named = new Uint8Array(70000)
    Object.assign(named, { extra: 1 })
    expect(shim.isDeepStrictEqual(named, new Uint8Array(70000))).toBe(true)
    expect(nodeIsDeepStrictEqual(named, new Uint8Array(70000))).toBe(false)
    const small = new Uint8Array(4)
    Object.assign(small, { extra: 1 })
    expect(shim.isDeepStrictEqual(small, new Uint8Array(4))).toBe(false)
  })

  it('util/types answers as Node does for an async generator and a look-alike error, and differently for a Proxy', async () => {
    const shim = await import('../polyfills/util-types.js')
    const types = (shim.default ?? shim) as typeof nodeTypes
    async function * gen (): AsyncGenerator<number> { yield 1 }
    expect(types.isAsyncFunction(gen)).toBe(true)
    expect(nodeTypes.isAsyncFunction(gen)).toBe(true)
    expect(types.isGeneratorFunction(gen)).toBe(nodeTypes.isGeneratorFunction(gen))
    expect(types.isNativeError(Object.create(Error.prototype))).toBe(false)
    expect(nodeTypes.isNativeError(Object.create(Error.prototype))).toBe(false)
    expect(types.isProxy(new Proxy({}, {}))).toBe(false)
    expect(nodeTypes.isProxy(new Proxy({}, {}))).toBe(true)
  })

  it('stream takes only streams as stages, starts with a 16 KiB buffer, and does not destroy a finished stream', () => {
    const source = new pageStream.PassThrough()
    const sink = new pageStream.PassThrough()
    expect(() => pageStream.pipeline(source, async function * (stage: AsyncIterable<unknown>) { yield * stage } as never, sink, () => {})).toThrow()
    const readable = new pageStream.Readable() as unknown as { _readableState: { highWaterMark: number, autoDestroy: boolean }, map?: unknown, toArray?: unknown, closed?: unknown }
    expect(readable._readableState.highWaterMark).toBe(16384)
    expect(readable._readableState.autoDestroy).toBe(false)
    expect([readable.map, readable.toArray, readable.closed]).toEqual([undefined, undefined, undefined])
  })

  it('events.once ignores a signal that is already aborted, where Node rejects', async () => {
    const { EventEmitter, once: shimOnce } = require('events/') as { EventEmitter: new () => object, once: (emitter: object, name: string, options?: object) => Promise<unknown> }
    expect(await fate(shimOnce(new EventEmitter(), 'x', { signal: AbortSignal.abort() }))).toBe('pending')
    expect(await fate(once(new (await import('node:events')).EventEmitter(), 'x', { signal: AbortSignal.abort() }))).toBe('rejected')
  })

  it('string_decoder strips a byte order mark and keeps the name ucs2', async () => {
    const shim = await import('../polyfills/string-decoder.js')
    const bytes = Buffer.from([0xEF, 0xBB, 0xBF, 0x61])
    expect(new shim.StringDecoder('utf8').write(bytes)).toBe('a')
    expect(new NodeStringDecoder('utf8').write(bytes)).toBe('\ufeffa')
    expect(new shim.StringDecoder('ucs2').encoding).toBe('ucs2')
    expect((new NodeStringDecoder('ucs2') as unknown as { encoding: string }).encoding).toBe('utf16le')
  })

  it('assert fails a non-string match and two different URLs as Node does, and words an unreadable falsy ok as Node does', async () => {
    const shim = (await import('../polyfills/assert.js')).default as unknown as typeof nodeAssert
    const pairs: Array<[string, () => void, () => void]> = [
      ['match(5, /5/)', () => shim.match(5 as never, /5/), () => nodeAssert.match(5 as never, /5/)],
      ['deepStrictEqual of two URLs', () => shim.deepStrictEqual(new URL('http://a'), new URL('http://b')), () => nodeAssert.deepStrictEqual(new URL('http://a'), new URL('http://b'))]
    ]
    for (const [, shimCall, nodeCall] of pairs) {
      expect(shimCall).toThrow()
      expect(nodeCall).toThrow()
    }
    // What differs is the text of a falsy `ok` with no message: Node puts the source of the call in it when it can read the file, and a page cannot.
    const failure = (call: () => void): Error => { try { call() } catch (error) { return error as Error } throw new Error('did not throw') }
    expect(failure(() => shim.ok(false)).message).toBe('false == true')
    expect(failure(() => nodeAssert.ok(false)).message).toMatch(/^(false == true|The expression evaluated to a falsy value:\n\n {2}[^\n]*\n)$/)
  })

  it('assert.throws and assert.rejects fail where Node fails: an error of another message, a function that throws before it returns a promise', async () => {
    const shim = (await import('../polyfills/assert.js')).default as unknown as typeof nodeAssert
    const fields = (caught: unknown): unknown => caught instanceof Error ? { code: (caught as { code?: unknown }).code, operator: (caught as { operator?: unknown }).operator, thrown: caught.message.includes('abd') } : caught
    const sync = (call: () => void): unknown => { try { call(); return 'passed' } catch (caught) { return fields(caught) } }
    const another = (assert: typeof nodeAssert): unknown => sync(() => { assert.throws(() => { throw new Error('abd') }, new Error('abc')) })
    expect(another(nodeAssert)).toMatchObject({ code: 'ERR_ASSERTION', operator: 'throws' })
    expect(another(shim)).toEqual(another(nodeAssert))
    const asynchronous = async (assert: typeof nodeAssert): Promise<unknown> => {
      try { await assert.rejects(() => { throw new Error('abd') }, new Error('abc')); return 'passed' } catch (caught) { return fields(caught) }
    }
    expect(await asynchronous(nodeAssert)).toEqual({ code: undefined, operator: undefined, thrown: true })
    expect(await asynchronous(shim)).toEqual(await asynchronous(nodeAssert))
  })

  it('assert names an argument with no prototype `[Object: null prototype]` in an error, where Node names its kind', async () => {
    const shim = (await import('../polyfills/assert.js')).default as unknown as typeof nodeAssert
    class Made { x = 1 }
    const bare = (value: object): object => Object.setPrototypeOf(value, null) as object
    const kinds: Array<[string, () => object]> = [
      ['Map', () => bare(new Map([[1, 2]]))], ['Set', () => bare(new Set([1]))], ['Uint8Array', () => bare(new Uint8Array(2))],
      ['ArrayBuffer', () => bare(new ArrayBuffer(2))], ['WeakMap', () => bare(new WeakMap())], ['Made', () => bare(new Made())]
    ]
    const errorOf = async (run: () => unknown): Promise<string> => {
      try { await run() } catch (error) { return (error as Error).message } return 'did not fail'
    }
    for (const [kind, make] of kinds) {
      const sync = (api: typeof nodeAssert): Promise<string> => errorOf(() => api.doesNotThrow(() => { throw new Error('x') }, make() as never))
      expect((await sync(shim)).endsWith('Received [Object: null prototype]'), kind).toBe(true)
      expect((await sync(nodeAssert)).endsWith(`Received [${kind}: null prototype]`), kind).toBe(true)
      const asynchronous = (api: typeof nodeAssert): Promise<string> => errorOf(() => api.doesNotReject(make() as never))
      expect((await asynchronous(shim)).endsWith('Received [Object: null prototype]'), kind).toBe(true)
      expect((await asynchronous(nodeAssert)).endsWith(`Received [${kind}: null prototype]`), kind).toBe(true)
    }
    // A Promise with no prototype cannot be told from an empty object by any script that does not attach a handler to it, so it prints as one.
    const promise = (api: typeof nodeAssert): Promise<string> => errorOf(() => api.doesNotThrow(() => { throw new Error('x') }, bare(Promise.resolve(1)) as never))
    expect((await promise(shim)).endsWith('Received [Object: null prototype] {}')).toBe(true)
    expect((await promise(nodeAssert)).endsWith('Received [Promise: null prototype]')).toBe(true)
    // The rows say so: none of the module's names is filed as matching Node, and the four that print an argument name why.
    const table = JSON.parse(readFileSync(fileURLToPath(new URL('../support.json', import.meta.url)), 'utf8')) as { modules: Array<{ runtime: string, name: string, rows: Array<{ level: string, members: string[], note: string }> }> }
    const rows = table.modules.find((module) => module.runtime === 'node' && module.name === 'assert')?.rows ?? []
    expect(rows.filter((row) => row.level === 'full')).toEqual([])
    for (const [member, claim] of [['Assert', 'Promise { <pending> }'], ['doesNotThrow', '[Object: null prototype]'], ['CallTracker', 'Promise { <pending> }'], ['doesNotReject', '[Object: null prototype]']]) {
      expect(rows.find((row) => row.members.includes(member as string))?.note, member).toContain(claim as string)
    }
  })

  it('url.pathToFileURL drops a trailing slash, and fileURLToPath ignores { windows: true }', async () => {
    const shim = await import('../polyfills/url.js')
    expect(shim.pathToFileURL('/tmp/').href).toBe('file:///tmp')
    // `windows: false` is Node's answer for a POSIX path on every host; the default takes the host's own (`file:///D:/tmp/` on Windows).
    expect(nodePathToFileURL('/tmp/', { windows: false }).href).toBe('file:///tmp/')
    expect((shim.fileURLToPath as (url: string, options: object) => string)('file:///C:/x/y', { windows: true })).toBe('/C:/x/y')
  })

  it('timers/promises rejects an aborted sleep with a plain Error named AbortError, and takes a delay that is not a number', async () => {
    const shim = await import('../polyfills/timers-promises.js')
    const error = await shim.setTimeout(10, 'x', { signal: AbortSignal.abort() }).catch((caught: unknown) => caught) as Error & { code?: string }
    expect(error.name).toBe('AbortError')
    expect(Object.getPrototypeOf(error)).toBe(Error.prototype)
    expect(await fate(shim.setTimeout('abc' as never, 'v'))).toBe('resolved')
    expect(await fate(nodeSleep('abc' as never, 'v'))).toBe('rejected')
  })

  it('buffer lacks base64url and copyBytesFrom, and reports a smaller kMaxLength', async () => {
    const shim = await import('../polyfills/buffer.js')
    expect(() => shim.Buffer.from('a').toString('base64url' as never)).toThrow(/Unknown encoding/)
    expect(Buffer.from('a').toString('base64url')).toBe('YQ')
    expect((shim.Buffer as unknown as { copyBytesFrom?: unknown }).copyBytesFrom).toBeUndefined()
    expect(shim.kMaxLength).toBe(2147483647)
    expect(nodeBufferConstants.MAX_LENGTH).toBe(9007199254740991)
  })

  it('zlib.codes is on the default export only, without the -4 and -6 entries', async () => {
    const shim = await import('../polyfills/zlib.js')
    const codes = (shim.default as unknown as { codes: Record<string, unknown> }).codes
    expect('-4' in codes || '-6' in codes).toBe(false)
    expect('undefined' in codes).toBe(true)
    expect('codes' in shim).toBe(false)
  })

  it('os answers placeholders and module lists what is mapped', async () => {
    const os = await import('../polyfills/os.js')
    expect([os.platform(), os.arch(), os.freemem(), os.loadavg(), os.networkInterfaces(), os.uptime()]).toEqual(['linux', 'x64', Number.MAX_VALUE, [], {}, 0])
    expect([os.version(), os.machine(), os.userInfo().username, os.userInfo().uid]).toEqual(['#1 SMP PREEMPT_DYNAMIC', 'x86_64', 'user', 1000])
    expect(os.version()).not.toBe(nodeOs.version())
    // A pid no process has: Node asks the system and throws, the shim answers the normal priority, and setPriority keeps nothing.
    expect(() => nodeOs.getPriority(2 ** 31 - 1)).toThrow()
    expect(os.getPriority(2 ** 31 - 1)).toBe(0)
    os.setPriority(10)
    expect(os.getPriority()).toBe(0)
    const module = (await import('../polyfills/module.js')).default as unknown as { builtinModules: string[], isBuiltin: (name: string) => boolean }
    expect(module.builtinModules).toEqual(expect.arrayContaining(['electron', 'node:sqlite']))
    expect([module.isBuiltin('electron'), module.isBuiltin('v8'), module.isBuiltin('node:sqlite'), module.isBuiltin('sqlite')]).toEqual([true, false, true, false])
  })

  it('vm.isContext is always false, and ChildProcess cannot be constructed', async () => {
    const vm = await import('../polyfills/vm.js')
    expect(vm.isContext({})).toBe(false)
    const { def } = await loadSurface('child_process')
    expect(() => new (def.ChildProcess as new () => unknown)()).toThrow(TypeError)
  })

  it('process.exit emits exit and then throws on a page', async () => {
    const { def } = await loadSurface('process')
    const seen: unknown[] = []
    ;(def.on as (name: string, listener: (code: number) => void) => void)('exit', (code) => seen.push(code))
    expect(() => (def.exit as (code: number) => void)(3)).toThrow(/cannot end its own process/)
    expect(seen).toEqual([3])
  })
})
