// The facts behind the rows of support.json that say something a presence check cannot: where a member works but
// not as Node's does, and what close() does with the port. Each case runs the shim's module and, where Node
// answers differently, Node's own `node:` module beside it, so the row is held to a measured difference.
// support-table.test.ts holds every row to the module's shape; the module's own tests hold the rest.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { EventEmitter as NodeEmitter, once } from 'node:events'
import { connect, createServer as createRealServer, type Server as RealServer } from 'node:net'
import { format as nodeFormat, inspect as nodeInspect, isDeepStrictEqual as nodeIsDeepStrictEqual, types as nodeTypes } from 'node:util'
import { fileURLToPath, fileURLToPath as nodeFileURLToPath, pathToFileURL as nodePathToFileURL } from 'node:url'
import nodeReadline from 'node:readline'
import nodeReadlinePromises from 'node:readline/promises'
import { PassThrough } from 'node:stream'
import nodeAssert from 'node:assert'
import nodeStream from 'node:stream'
import nodeOs from 'node:os'
import nodeZlib from 'node:zlib'
import nodePath from 'node:path'
import { StringDecoder as NodeStringDecoder } from 'node:string_decoder'
import { setTimeout as nodeSleep } from 'node:timers/promises'
import { createSecretKey as nodeCreateSecretKey, KeyObject as NodeKeyObject, randomFillSync as nodeRandomFillSync } from 'node:crypto'
import { constants as nodeBufferConstants, kStringMaxLength as nodeBufferKStringMaxLength } from 'node:buffer'
import * as nodeSqlite from 'node:sqlite'
import esbuild from 'esbuild'
import { BroadcastChannel as NodeBroadcastChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { orivonShimPlugin } from '../bundler/esbuild-plugin.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../globals.js'
import { createServerFactory } from '../net/server.js'
import { createServer as createHttpServer, kListen } from '../http/server.js'
import { listenViaRealSocket } from './support/real-tcp-listen.js'
import { fetchFrom, rawExchange, stopServers } from './support/http-server-harness.js'
import { pageStream } from './support/page-stream.js'
import { shimEsbuildPlugin } from './support/shim-esbuild-plugin.js'
import { loadSurface } from './support/support-surface.js'
import { inNode as replInNode, inShim as replInShim, type Context as ReplContext } from '../repl/tests/repl-support.js'
import { inNode as domainInNode, inShim as domainInShim, withPage as withDomainPage } from '../polyfills/tests/domain-support.js'
import type { SupportTable, SupportTableRow } from '../support-table.js'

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

/** The note of the `events` row that holds `EventEmitter` and `once`. */
function eventEmitterRowNote (): string {
  const table = JSON.parse(readFileSync(new URL('../support.json', import.meta.url), 'utf8')) as { modules: Array<{ runtime: string, name: string, rows: Array<{ members: string[], note: string }> }> }
  return table.modules.find((module) => module.runtime === 'node' && module.name === 'events')?.rows.find((row) => row.members.includes('once'))?.note ?? ''
}

/** The note of the `v8` row that holds `member`. */
function v8RowNote (member: string): string {
  const table = JSON.parse(readFileSync(new URL('../support.json', import.meta.url), 'utf8')) as { modules: Array<{ runtime: string, name: string, rows: Array<{ members: string[], note: string }> }> }
  return table.modules.find((module) => module.runtime === 'node' && module.name === 'v8')?.rows.find((row) => row.members.includes(member))?.note ?? ''
}

/** The note of the `v8` row that holds `serialize`. */
function serializerRowNote (): string {
  return v8RowNote('serialize')
}

/** The rows of a Node module in `support.json`, each with the level and the note it holds. */
function moduleRows (name: string): Array<{ level: string, members: string[], note: string, report: string }> {
  const table = JSON.parse(readFileSync(new URL('../support.json', import.meta.url), 'utf8')) as { modules: Array<{ runtime: string, name: string, rows: Array<{ level: string, members: string[], note: string, report: string }> }> }
  return table.modules.find((module) => module.runtime === 'node' && module.name === name)?.rows ?? []
}

/**
 * What a terminal interface asks of its input and of `process` on Ctrl+Z with no `'SIGTSTP'` listener, with a
 * `process.kill` that records its calls: the real one would stop the process that runs this test.
 */
async function ctrlZWithNoListener (readline: typeof nodeReadline): Promise<{ raw: boolean[], killed: unknown[][], sigcont: number }> {
  const input = new PassThrough()
  const raw: boolean[] = []
  Object.assign(input, { setRawMode (mode: boolean) { raw.push(mode); return input } })
  const killed: unknown[][] = []
  const realKill = process.kill
  const listenersBefore = process.listeners('SIGCONT')
  process.kill = ((...args: unknown[]) => { killed.push(args); return true }) as typeof process.kill
  try {
    const rl = readline.createInterface({ input, output: new PassThrough(), terminal: true })
    input.write('ab\x1a')
    await sleep(10)
    const added = process.listeners('SIGCONT').filter((listener) => !listenersBefore.includes(listener))
    const answer = { raw: [...raw], killed: killed.map((call) => [...call]), sigcont: added.length }
    for (const listener of added) process.off('SIGCONT', listener as () => void)
    rl.close()
    return answer
  } finally { process.kill = realKill }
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

  it('crypto.KeyObject arrives as an empty object through structuredClone, where Node keeps the key', async () => {
    const shim = await import('../polyfills/crypto.js')
    const copy = structuredClone(shim.createSecretKey(Buffer.from('abcd')))
    expect(Object.keys(copy)).toEqual([])
    expect(copy instanceof shim.KeyObject).toBe(false)
    const real = structuredClone(nodeCreateSecretKey(Buffer.from('abcd')))
    expect(real instanceof NodeKeyObject).toBe(true)
    expect(real.export().toString()).toBe('abcd')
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

  it('stream is readable-stream 4 with Node 24\'s additions: a 64 KiB buffer, auto-destroy, the iterator helpers and the state accessors', () => {
    const readable = new pageStream.Readable() as unknown as { _readableState: { highWaterMark: number, autoDestroy: boolean }, map?: unknown, toArray?: unknown, closed?: unknown }
    expect(readable._readableState.highWaterMark).toBe(65536)
    expect(readable._readableState.autoDestroy).toBe(true)
    // Node on Linux, as the shim answers; Node on Windows keeps 16 KiB.
    expect(new nodeStream.Readable().readableHighWaterMark).toBe(process.platform === 'win32' ? 16384 : 65536)
    expect(typeof readable.map).toBe('function')
    expect(typeof readable.toArray).toBe('function')
    expect(readable.closed).toBe(false)
  })

  it('stream\'s classes word a few refusals as Node 18 did, where Node 24 words them otherwise, and a chunk is no longer one of them', () => {
    const refusal = (kit: typeof nodeStream): string => { try { new kit.Writable({ write (_c, _e, done) { done() } }).write(5 as never); return '' } catch (error) { return (error as Error).message } }
    expect(refusal(nodeStream)).toMatch(/Buffer, TypedArray, or DataView/)
    expect(refusal(pageStream)).toBe(refusal(nodeStream))
    // What stays Node 18's: the callback `map` is given.
    const mapRefusal = (kit: typeof nodeStream): string => { try { (kit.Readable.from([1]) as unknown as { map: (fn: unknown) => unknown }).map('x'); return '' } catch (error) { return (error as Error).message } }
    expect(mapRefusal(nodeStream)).not.toBe(mapRefusal(pageStream))
  })

  it('EventEmitter words the error of an unheard \'error\' event with util.inspect, which writes a settled Promise otherwise than Node, and its row says so', async () => {
    const { EventEmitter: ShimEmitter } = await import('../polyfills/events.js')
    const { inspect } = await import('../polyfills/util.js')
    const note = eventEmitterRowNote()
    class Plain { a = 1 }
    const cycle: Record<string, unknown> = { a: 1 }
    cycle.self = cycle
    const emitted = (Emitter: new () => { emit: (name: string, value: unknown) => boolean }, value: unknown): { code: string, message: string, context: unknown } => {
      try { new Emitter().emit('error', value) } catch (error) { return error as { code: string, message: string, context: unknown } }
      throw new Error('an unheard error event did not throw')
    }
    // The value util.inspect writes otherwise than Node, with the words the row uses for it.
    const differing: Array<[string, unknown]> = [
      ['a settled `Promise`', Promise.resolve(1)]
    ]
    for (const [words, value] of differing) {
      const shim = emitted(ShimEmitter as never, value)
      const node = emitted(NodeEmitter as never, value)
      expect([words, shim.code, Object.is(shim.context, value)]).toEqual([words, node.code, true])
      expect(shim.message).toBe(`Unhandled error. (${inspect(value)})`)
      expect(node.message).toBe(`Unhandled error. (${nodeInspect(value)})`)
      expect([words, shim.message]).not.toEqual([words, node.message])
      expect([words, note.includes(words)]).toEqual([words, true])
    }
    // Every other value is written as Node writes it, and the row says so.
    expect(note).toContain('Node\'s for every value but those `util.inspect`\'s row names')
    const equal: Array<[string, unknown]> = [
      ['a string with no single quote', 'say "hi"'],
      ['a string holding a single quote', 'can\'t connect'],
      ['a string holding both kinds of quote', 'it\'s "quoted"'],
      ['a number but `-0`', -5],
      ['`-0`', -0],
      ['a bigint', 10n],
      ['a symbol', Symbol('s')],
      ['a boolean', true],
      ['`null`', null],
      ['`undefined`', undefined],
      ['a regular expression', /x/g],
      ['a named function', function named () {}],
      ['an anonymous function', () => 1],
      ['a class itself', class Itself {}],
      ['a short plain object or array', { a: [1, 'b', null] }],
      ['a `Date`', new Date(0)],
      ['a `Map`', new Map([[1, 2]])],
      ['a `Set`', new Set([1])],
      ['a typed array', new Uint8Array([1, 2])],
      ['a boxed primitive', new Number(1)],
      ['an object with no prototype', Object.assign(Object.create(null) as object, { a: 1 })],
      ['an object with symbol keys', { [Symbol('k')]: 1 }],
      ['a cycle', cycle],
      ['a `WeakMap`', new WeakMap()],
      ['a class instance', new Plain()],
      ['an array of more than 6 numbers', [1, 2, 3, 4, 5, 6, 7, 8]]
    ]
    for (const [words, value] of equal) {
      expect([words, emitted(ShimEmitter as never, value).message]).toEqual([words, emitted(NodeEmitter as never, value).message])
    }
  })

  it('events.once does not hear an abort of its signal that an earlier listener stopped with stopImmediatePropagation, on any emitter, nor an event on an EventTarget so stopped, where Node does', async () => {
    const { once: shimOnce, EventEmitter: ShimEmitter } = await import('../polyfills/events.js')
    const stopped = async (wait: (target: EventTarget) => Promise<unknown>): Promise<'resolved' | 'rejected' | 'pending'> => {
      const target = new EventTarget()
      target.addEventListener('x', (event) => event.stopImmediatePropagation())
      const outcome = fate(wait(target))
      target.dispatchEvent(new Event('x'))
      return await outcome
    }
    expect(await stopped(async (target) => await shimOnce(target as never, 'x'))).toBe('pending')
    expect(await stopped(async (target) => await once(target, 'x'))).toBe('resolved')
    const signalStopped = async (wait: (emitter: unknown, signal: AbortSignal) => Promise<unknown>, emitter: unknown): Promise<'resolved' | 'rejected' | 'pending'> => {
      const controller = new AbortController()
      controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation())
      const outcome = fate(wait(emitter, controller.signal))
      controller.abort()
      return await outcome
    }
    const shimWait = async (emitter: unknown, signal: AbortSignal): Promise<unknown> => await shimOnce(emitter as never, 'y', { signal })
    const nodeWait = async (emitter: unknown, signal: AbortSignal): Promise<unknown> => await once(emitter as never, 'y', { signal })
    expect(await signalStopped(shimWait, new EventTarget())).toBe('pending')
    expect(await signalStopped(nodeWait, new EventTarget())).toBe('rejected')
    expect(await signalStopped(shimWait, new (ShimEmitter as never as new () => object)())).toBe('pending')
    expect(await signalStopped(nodeWait, new NodeEmitter())).toBe('rejected')
    expect(eventEmitterRowNote()).toContain('whatever the emitter')
  })

  it('string_decoder strips a byte order mark and keeps the name ucs2', async () => {
    const shim = await import('../polyfills/string-decoder.js')
    const bytes = Buffer.from([0xEF, 0xBB, 0xBF, 0x61])
    expect(new shim.StringDecoder('utf8').write(bytes)).toBe('a')
    expect(new NodeStringDecoder('utf8').write(bytes)).toBe('\ufeffa')
    expect(new shim.StringDecoder('ucs2').encoding).toBe('ucs2')
    expect((new NodeStringDecoder('ucs2') as unknown as { encoding: string }).encoding).toBe('utf16le')
  })

  it('stream\'s setEncoding of UTF-16LE text turns a lone high surrogate at the end into U+FFFD, and joins a surrogate pair split across three chunks, where Node keeps the surrogate and delivers two strings', async () => {
    // One program on the page's Readable (bundled for a page, so it decodes through the shim's string_decoder) and on Node's.
    const program = `async (Readable, Buffer, cases) => {
      const result = {}
      for (const [name, chunks] of Object.entries(cases)) {
        const readable = new Readable({ read () {} })
        readable.setEncoding('utf16le')
        const parts = []
        const done = new Promise((resolve) => { readable.on('data', (part) => { parts.push(part) }); readable.on('end', resolve) })
        for (const chunk of chunks) readable.push(Buffer.from(chunk))
        readable.push(null)
        await done
        result[name] = parts
      }
      return result
    }`
    // The bytes of U+D83D are 3d d8 and of U+DE00 00 de.
    const cases = {
      loneHighSurrogate: [[0x3d, 0xd8]],
      pairInOneChunk: [[0x3d, 0xd8, 0x00, 0xde]],
      pairSplitAfterItsHighHalf: [[0x3d, 0xd8], [0x00], [0xde]],
      pairSplitInsideItsHighHalf: [[0x3d], [0xd8, 0x00], [0xde]]
    }
    const built = await esbuild.build({
      stdin: { contents: `import { Buffer } from 'buffer'\nimport { Readable } from 'stream'\nglobalThis.__utf16Claim = (${program})(Readable, Buffer, ${JSON.stringify(cases)})`, resolveDir: process.cwd(), sourcefile: 'utf16-claim.js', loader: 'js' },
      bundle: true,
      platform: 'browser',
      format: 'iife',
      write: false,
      plugins: [shimEsbuildPlugin()],
      logLevel: 'silent'
    })
    const [output] = built.outputFiles
    if (output === undefined) throw new Error('esbuild produced no output for the UTF-16LE claim')
    // eslint-disable-next-line no-new-func -- runs esbuild's own IIFE output, the same way a <script> tag would.
    new Function(output.text)()
    const onPage = await (globalThis as unknown as { __utf16Claim: Promise<Record<string, string[]>> }).__utf16Claim
    const onNode = await (0, eval)(program)(nodeStream.Readable, Buffer, cases) as Record<string, string[]>
    expect(onNode.loneHighSurrogate).toEqual(['\ud83d'])
    expect(onPage.loneHighSurrogate).toEqual(['\ufffd'])
    expect(onNode.pairSplitInsideItsHighHalf).toEqual(['\ud83d', '\ude00'])
    expect(onPage.pairSplitInsideItsHighHalf).toEqual(['\u{1f600}'])
    // Where the chunks split the pair in other places Node, too, delivers it as one character.
    expect(onNode.pairInOneChunk).toEqual(['\u{1f600}'])
    expect(onPage.pairInOneChunk).toEqual(['\u{1f600}'])
    expect(onNode.pairSplitAfterItsHighHalf).toEqual(['\u{1f600}'])
    expect(onPage.pairSplitAfterItsHighHalf).toEqual(['\u{1f600}'])
  }, 60_000)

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

  it('url.pathToFileURL keeps a trailing slash, and both file URL functions read { windows: true } as Node does', async () => {
    const shim = await import('../polyfills/url.js')
    expect(shim.pathToFileURL('/tmp/').href).toBe('file:///tmp/')
    expect(shim.pathToFileURL('/tmp/').href).toBe(nodePathToFileURL('/tmp/', { windows: false }).href)
    expect(shim.fileURLToPath('file:///C:/x/y', { windows: true })).toBe('C:\\x\\y')
    expect(shim.fileURLToPath('file:///C:/x/y', { windows: true })).toBe(nodeFileURLToPath('file:///C:/x/y', { windows: true }))
    expect(shim.pathToFileURL('C:\\x y\\', { windows: true }).href).toBe(nodePathToFileURL('C:\\x y\\', { windows: true }).href)
  })

  it('timers/promises rejects an aborted sleep with Node\'s AbortError, and refuses a delay that is not a number', async () => {
    const shim = await import('../polyfills/timers-promises.js')
    const error = await shim.setTimeout(10, 'x', { signal: AbortSignal.abort() }).catch((caught: unknown) => caught) as Error & { code?: string }
    const theirs = await nodeSleep(10, 'x', { signal: AbortSignal.abort() }).catch((caught: unknown) => caught) as Error & { code?: string }
    expect(error.name).toBe('AbortError')
    expect(error.code).toBe('ABORT_ERR')
    expect(Object.getPrototypeOf(error)).not.toBe(Error.prototype)
    expect(Object.getPrototypeOf(error).constructor.name).toBe(Object.getPrototypeOf(theirs).constructor.name)
    expect(Object.keys(error)).toEqual(Object.keys(theirs))
    expect(await fate(shim.setTimeout('abc' as never, 'v'))).toBe('rejected')
    expect(await fate(nodeSleep('abc' as never, 'v'))).toBe('rejected')
    const refused = await shim.setTimeout('abc' as never, 'v').catch((caught: unknown) => caught) as Error & { code?: string }
    expect(refused.code).toBe('ERR_INVALID_ARG_TYPE')
  })

  it('buffer has base64url and copyBytesFrom and reports Node\'s limits, and is still not Node\'s own class', async () => {
    const shim = await import('../polyfills/buffer.js')
    expect(shim.Buffer.from('a').toString('base64url')).toBe(Buffer.from('a').toString('base64url'))
    expect(typeof (shim.Buffer as unknown as typeof Buffer).copyBytesFrom).toBe('function')
    expect(shim.kMaxLength).toBe(nodeBufferConstants.MAX_LENGTH)
    expect(shim.kStringMaxLength).toBe(nodeBufferKStringMaxLength)
    expect({ ...shim.constants }).toEqual({ ...nodeBufferConstants })
    expect(shim.default.constants).toBe(shim.constants)
    // What keeps `Buffer` partial: the package's own marker, which Node's class does not carry.
    expect((shim.Buffer as unknown as { TYPED_ARRAY_SUPPORT?: boolean }).TYPED_ARRAY_SUPPORT).toBe(true)
    expect((Buffer as unknown as { TYPED_ARRAY_SUPPORT?: boolean }).TYPED_ARRAY_SUPPORT).toBeUndefined()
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
    expect([module.isBuiltin('electron'), module.isBuiltin('node:no-such-builtin-a'), module.isBuiltin('node:sqlite'), module.isBuiltin('sqlite')]).toEqual([true, false, true, false])
  })

  it('vm.isContext answers as Node does for a plain and a contextified object, and ChildProcess cannot be constructed', async () => {
    const vm = await import('../polyfills/vm.js')
    const nodeVm = await import('node:vm')
    const plain = {}
    const contextified = vm.createContext({})
    expect([vm.isContext(plain), vm.isContext(contextified)]).toEqual([nodeVm.isContext(plain), nodeVm.isContext(nodeVm.createContext({}))])
    expect(() => vm.isContext(1 as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: expect.stringContaining('The "object" argument must be of type object') }))
    const { def } = await loadSurface('child_process')
    expect(() => new (def.ChildProcess as new () => unknown)()).toThrow(TypeError)
  })

  it('readline: Ctrl+Z in a terminal interface with no SIGTSTP listener stops Node on Linux and macOS and changes nothing on a page, and the rows of Interface and createInterface in readline and readline/promises say so', async () => {
    const shimReadline = (await import('../polyfills/readline.js')).default as unknown as typeof nodeReadline
    const shimPromises = (await import('../polyfills/readline-promises.js')).default
    // Node leaves raw mode, stops its process and waits for SIGCONT on Linux and macOS, and does nothing on Windows.
    const stops = process.platform !== 'win32'
    const modules: Array<[string, typeof nodeReadline, typeof nodeReadline]> = [
      ['readline', nodeReadline, shimReadline],
      ['readline/promises', nodeReadlinePromises as unknown as typeof nodeReadline, shimPromises as unknown as typeof nodeReadline]
    ]
    for (const [name, node, shim] of modules) {
      const real = await ctrlZWithNoListener(node)
      expect([name, real]).toEqual([name, stops ? { raw: [true, false], killed: [[process.pid, 'SIGTSTP']], sigcont: 1 } : { raw: [true], killed: [], sigcont: 0 }])
      expect([name, await ctrlZWithNoListener(shim)]).toEqual([name, { raw: [true], killed: [], sigcont: 0 }])
      const rows = moduleRows(name)
      const different = rows.find((row) => row.members.includes('Interface'))
      expect([name, different?.level, [...(different?.members ?? [])].sort()]).toEqual([name, 'different', ['Interface', 'createInterface']])
      for (const words of ['Ctrl+Z', 'no `SIGTSTP` listener', 'as Node does on Windows', 'Linux and macOS', '`SIGCONT`']) expect([name, different?.note.includes(words), words]).toEqual([name, true, words])
      expect([name, different?.report]).toEqual([name, 'ctrl-z with no SIGTSTP listener changes nothing'])
    }
    // The rest of the two modules is Node's, so no other row says otherwise.
    expect(moduleRows('readline').filter((row) => row.level !== 'full').map((row) => row.members)).toEqual([['Interface', 'createInterface']])
    expect(moduleRows('readline/promises').filter((row) => row.level === 'full').map((row) => row.members)).toEqual([['Readline']])
  })

  it('process.exit emits exit with the code and then throws on a page, where Node ends with that code; reallyExit and abort throw without the event', async () => {
    const { def } = await loadSurface('process')
    const seen: unknown[] = []
    ;(def.on as (name: string, listener: (code: number) => void) => void)('exit', (code) => seen.push(code))
    expect(() => (def.exit as (code: number) => void)(3)).toThrow(/cannot end its own process/)
    expect(seen).toEqual([3])
    // Node runs the same sequence, then ends with the code as its status.
    const node = spawnSync(process.execPath, ['-e', "process.on('exit', (code) => console.log('exit', code)); process.exit(3)"], { encoding: 'utf8' })
    expect([node.status, node.stdout]).toEqual([3, 'exit 3\n'])
    // A second exit() on the page throws again and does not emit the event again, as Node's `_exiting` keeps it to one.
    expect(() => (def.exit as () => void)()).toThrow(/cannot end its own process/)
    expect(seen).toEqual([3])
    // reallyExit is exit without the event and abort ends without it too: Node ends at once, with a status or SIGABRT.
    expect(() => (def.reallyExit as (code: number) => void)(5)).toThrow(expect.objectContaining({ api: 'process.exit', code: 'ERR_ORIVON_PROCESS_EXIT' }))
    expect(() => (def.abort as () => void)()).toThrow(expect.objectContaining({ api: 'process.abort', code: 'ERR_ORIVON_PROCESS_EXIT' }))
    expect(seen).toEqual([3])
  })

  it('worker_threads.BroadcastChannel is the platform\'s, so it has no ref or unref where Node\'s has both, and its row says so', async () => {
    // A page's own channel, which has neither method. The shim's is made over whatever the platform has, so it adds none.
    class PageBroadcastChannel extends EventTarget {
      constructor (readonly name: string) { super() }
      postMessage (): void {}
      close (): void {}
    }
    vi.stubGlobal('BroadcastChannel', PageBroadcastChannel)
    vi.resetModules()
    try {
      const shim = await import('../polyfills/worker-threads.js')
      const channel = new shim.BroadcastChannel('claims') as unknown as { ref?: unknown, unref?: unknown }
      expect([typeof channel.ref, typeof channel.unref]).toEqual(['undefined', 'undefined'])
      // Whatever the platform's channel reaches, this one reaches: it is a subclass, so it is no narrower than the platform's.
      expect(Object.getPrototypeOf(shim.BroadcastChannel)).toBe(PageBroadcastChannel)
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
    const node = new NodeBroadcastChannel('claims')
    expect([typeof node.ref, typeof node.unref]).toEqual(['function', 'function'])
    node.close()
    // The row files it where the difference is: `different`, the origin-wide reach and the missing methods said.
    const table = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'support.json'), 'utf8')) as { modules: Array<{ name: string, rows: Array<{ level: string, members: string[], note: string, report: string }> }> }
    const row = table.modules.find((module) => module.name === 'worker_threads')?.rows.find((each) => each.members.includes('BroadcastChannel'))
    expect(row).toMatchObject({ level: 'different', members: ['BroadcastChannel'] })
    expect(row?.note).toMatch(/every tab/)
    expect(row?.note).toMatch(/ref\(\)/)
    expect(row?.note).toMatch(/unref\(\)/)
    expect(row?.report).not.toBe('')
  })

  it('process.exitCode takes what Node accepts and refuses what it refuses, in Node\'s words', () => {
    // The same assignments, as a case both sides run (process-cases.cjs): the value read back, or the error's code and message.
    const node = spawnSync(process.execPath, [fileURLToPath(new URL('./process-cases-node.cjs', import.meta.url)), 'exit-code-assignments'], { encoding: 'utf8' })
    const target: GlobalsTarget = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const processCases = require('./process-cases.cjs') as Record<string, (process: unknown) => unknown>
    const shim = processCases['exit-code-assignments']?.(target.process)
    expect(JSON.parse(JSON.stringify(shim))).toEqual(JSON.parse(node.stdout))
  })

  it('process.emitWarning emits its event in a microtask, in order with promise continuations, where a CommonJS script of Node runs it first', async () => {
    // The same lines on both sides: a promise continuation, the warning, a nextTick, as text so both run them. The log is
    // read once every task has had its turn. The default listener is removed so nothing is printed.
    const body = "const log = []; process.removeAllListeners('warning'); process.on('warning', () => log.push('warning')); Promise.resolve().then(() => log.push('promise')); process.emitWarning('w'); process.nextTick(() => log.push('tick')); return new Promise((resolve) => setTimeout(() => resolve(log), 30))"
    const target: GlobalsTarget = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const shim = await (new Function('process', 'setTimeout', body)(target.process, target.setTimeout) as Promise<string[]>)
    // Node's CommonJS script drains its tick queue before any promise continuation: the listener comes first. Node's ES
    // module runs the continuation first, as the page does. The page's order is Chromium's too: nextTick is a microtask there.
    const commonjs = spawnSync(process.execPath, ['-e', `(() => {${body}})().then((log) => console.log(JSON.stringify(log)))`], { encoding: 'utf8' })
    const module = spawnSync(process.execPath, ['--input-type=module', '-e', `console.log(JSON.stringify(await (() => {${body}})()))`], { encoding: 'utf8' })
    expect(JSON.parse(commonjs.stdout)).toEqual(['warning', 'tick', 'promise'])
    expect(JSON.parse(module.stdout)).toEqual(['promise', 'warning', 'tick'])
    expect(shim).toEqual(['promise', 'warning', 'tick'])
    // The row says so: `different`, with the microtask named.
    const table = JSON.parse(readFileSync(new URL('../support.json', import.meta.url), 'utf8')) as { modules: Array<{ name: string, runtime: string, rows: Array<{ level: string, members: string[], note: string }> }> }
    const row = table.modules.find((entry) => entry.runtime === 'node' && entry.name === 'process')?.rows.find((entry) => entry.members.includes('emitWarning'))
    expect(row?.level).toBe('different')
    expect(row?.note).toMatch(/microtask/)
  })

  it('on a page the capture callback takes what a nextTick or setImmediate callback throws, and a timer\'s throw and an unhandled rejection reach the page\'s own handlers', async () => {
    // A fresh Node holds the page's process on a target of its own, so Node's `uncaughtException` and `unhandledRejection`
    // stand for the window's `error` and `unhandledrejection`, which the page's own handlers listen to.
    const folder = mkdtempSync(join(nodeOs.tmpdir(), 'orivon-capture-'))
    const built = await esbuild.build({ entryPoints: [fileURLToPath(new URL('../globals.ts', import.meta.url))], bundle: true, platform: 'neutral', format: 'esm', write: false, logLevel: 'silent' })
    writeFileSync(join(folder, 'globals.mjs'), built.outputFiles[0]?.text ?? '')
    const program = `
      import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } from './globals.mjs'
      const seen = { callback: [], pageError: [], pageRejection: [] }
      process.on('uncaughtException', (error) => seen.pageError.push(error.message))
      process.on('unhandledRejection', (reason) => seen.pageRejection.push(reason.message))
      const target = {}
      installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY, reportError: (error) => seen.pageError.push('reported ' + error.message) }, target)
      target.process.setUncaughtExceptionCaptureCallback((error) => seen.callback.push(error.message))
      target.process.nextTick(() => { throw new Error('tick') })
      target.setImmediate(() => { throw new Error('immediate') })
      target.setTimeout(() => { throw new Error('timeout') }, 1)
      Promise.reject(new Error('rejection'))
      setTimeout(() => console.log(JSON.stringify(seen)), 100)
    `
    writeFileSync(join(folder, 'program.mjs'), program)
    const run = spawnSync(process.execPath, ['--no-warnings', join(folder, 'program.mjs')], { encoding: 'utf8' })
    rmSync(folder, { recursive: true, force: true })
    expect(JSON.parse(run.stdout)).toEqual({ callback: ['tick', 'immediate'], pageError: ['timeout'], pageRejection: ['rejection'] })
    // The row says so, and says where a forked child or a thread differs.
    const table = JSON.parse(readFileSync(new URL('../support.json', import.meta.url), 'utf8')) as { modules: Array<{ name: string, runtime: string, rows: Array<{ members: string[], note: string }> }> }
    const row = table.modules.find((entry) => entry.runtime === 'node' && entry.name === 'process')?.rows.find((entry) => entry.members.includes('setUncaughtExceptionCaptureCallback'))
    expect(row?.note).toMatch(/`nextTick` or `setImmediate`/)
    expect(row?.note).toMatch(/timer[^.]*unhandled rejection[^.]*page's own handlers/)
    expect(row?.note).toMatch(/forked child or a thread/)
    expect(row?.note).not.toMatch(/\(a tick, an immediate, an unhandled rejection\)/)
  })
})

describe('sys and punycode, the two modules whose deprecation warning the shim does not print', () => {
  interface Row { level: string, members: string[], note?: string, report?: string }
  const rowsOf = (name: string): Row[] => {
    const table = JSON.parse(readFileSync(new URL('../support.json', import.meta.url), 'utf8')) as { modules: Array<{ name: string, rows: Row[] }> }
    return table.modules.find((module) => module.name === name)?.rows ?? []
  }

  it('sys is util, and each row of it is util\'s: a `full` one is filed `different` for the warning it lacks, the others keep their note and report', async () => {
    const sys = (await import('../polyfills/sys.js')).default
    const util = (await import('../polyfills/util.js')).default
    expect(sys).toBe(util)
    const utilRows = rowsOf('util')
    const sysRows = rowsOf('sys')
    expect(sysRows).toHaveLength(utilRows.length)
    utilRows.forEach((row, index) => {
      const own = sysRows[index] as Row
      expect(own.members).toEqual(row.members)
      if (row.level === 'full') {
        expect(own.level).toBe('different')
        expect(own.note).toContain('DEP0025')
      } else {
        expect({ level: own.level, note: own.note, report: own.report }).toEqual({ level: row.level, note: row.note, report: row.report })
      }
    })
    expect(utilRows.some((row) => row.level === 'full')).toBe(true)
  })

  it('Node prints DEP0025 for sys and DEP0040 for punycode when a file outside node_modules requires them, and the shim prints neither as either loads', async () => {
    const codes = (script: string): string[] => {
      const { stdout } = spawnSync(process.execPath, ['-e', `process.on('warning', (w) => console.log(w.code)); ${script}`], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } })
      return stdout.split('\n').filter((line) => line !== '').sort()
    }
    expect(codes("require('node:sys'); require('node:punycode')")).toEqual(['DEP0025', 'DEP0040'])

    const warned: Array<{ code?: string }> = []
    const handler = (warning: { code?: string }): void => { warned.push(warning) }
    process.on('warning', handler)
    try {
      const { default: punycode } = await import('../polyfills/punycode.js')
      const { default: sys } = await import('../polyfills/sys.js')
      expect([typeof punycode.encode, typeof sys.format]).toEqual(['function', 'function'])
      await sleep(30)
    } finally {
      process.off('warning', handler)
    }
    expect(warned.map((warning) => warning.code)).toEqual([])
  })

  it('the punycode row says what differs: the warning', () => {
    const rows = rowsOf('punycode')
    expect(rows.map((row) => row.level)).toEqual(['different'])
    expect(rows[0]?.note).toContain('DEP0040')
  })
})

describe('where v8 and trace_events work but not as Node\'s do', () => {
  const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

  it('v8.serialize writes a few values in another form than V8, which Node reads back as the same value', async () => {
    const shim = (await import('../v8/v8.js')).default
    const { default: nodeV8 } = await import('node:v8')
    const held = [1.5, 2]
    const sliced = ('\u0100' + 'a'.repeat(14)).slice(1)
    const accessor = [1, 2]
    Object.defineProperty(accessor, '0', { get () { return 5 }, enumerable: true, configurable: true })
    for (const value of [held, sliced, accessor]) {
      const ours = shim.serialize(value)
      expect(hexOf(ours)).not.toBe(nodeV8.serialize(value).toString('hex'))
      expect(nodeV8.deserialize(Buffer.from(ours))).toEqual(nodeV8.deserialize(nodeV8.serialize(value)))
    }
  })

  it('v8.serialize writes an array V8 holds with holes in the dense form, where Node writes it sparse', async () => {
    const shim = (await import('../v8/v8.js')).default
    const { default: nodeV8 } = await import('node:v8')
    const holey = Array<number>(2)
    holey[0] = 1
    holey[1] = 2
    const outOfOrder: number[] = []
    outOfOrder[1] = 1
    outOfOrder[0] = 2
    const deleted = [1, 2, 3]
    delete deleted[1]
    deleted[1] = 2
    for (const array of [holey, outOfOrder, deleted]) {
      expect(nodeV8.serialize(array).toString('hex').slice(0, 6)).toBe('ff0f61')
      expect(hexOf(shim.serialize(array)).slice(0, 6)).toBe('ff0f41')
      expect(nodeV8.deserialize(Buffer.from(shim.serialize(array)))).toEqual(array)
    }
    expect(serializerRowNote()).toMatch(/holes in its element store.*sparse form.*dense/)
  })

  it('v8.serialize writes a Proxy as the object it stands for, where Node refuses it', async () => {
    const shim = (await import('../v8/v8.js')).default
    const { default: nodeV8 } = await import('node:v8')
    expect(() => nodeV8.serialize(new Proxy({ a: 1 }, {}))).toThrow(/could not be cloned/)
    expect(shim.deserialize(shim.serialize(new Proxy({ a: 1 }, {})))).toEqual({ a: 1 })
    expect(serializerRowNote()).toContain('`Proxy`')
  })

  it('v8.serialize writes a platform object of the page as a plain object, where Node refuses it', async () => {
    const shim = (await import('../v8/v8.js')).default
    const { default: nodeV8 } = await import('node:v8')
    const { port1, port2 } = new MessageChannel()
    try {
      expect(() => nodeV8.serialize(port1)).toThrow(/Unserializable host object: MessagePort/)
      expect(hexOf(shim.serialize(port1))).toBe('ff0f6f7b00')
      expect(shim.deserialize(shim.serialize({ port: port1 }))).toEqual({ port: {} })
      expect(serializerRowNote()).toContain('platform object')
      expect(serializerRowNote()).toContain('`MessagePort`')
    } finally {
      port1.close()
      port2.close()
    }
  })

  it('v8.deserialize copies a view it cannot align into a slice of the buffer pool, as Node does, and holds the three deserializer names `full`', async () => {
    const shim = (await import('../v8/v8.js')).default
    const { default: nodeV8 } = await import('node:v8')
    // The bytes of a view start at offset 5 of the stream when their length is a one-byte varint and at 7 when it is a
    // three-byte one (16 KiB or more), which two does not divide; at 6, between, it does.
    const sizes = [2, 9000]
    for (const length of sizes) {
      const written = nodeV8.serialize(new Uint16Array(Array.from({ length }, (_, index) => index)))
      const own = Buffer.from(new Uint8Array(written).buffer, 0, written.length)
      const theirs = nodeV8.deserialize(own) as Uint16Array
      const ours = shim.deserialize(own) as Uint16Array
      expect(Array.from(ours)).toEqual(Array.from(theirs))
      // A small copy is a slice of the 8 KiB pool, a copy of 4 KiB or more is a buffer of its own size, in both.
      expect([ours.buffer.byteLength, ours.byteOffset + ours.byteLength <= ours.buffer.byteLength]).toEqual([theirs.buffer.byteLength, true])
      expect(ours.buffer.byteLength).toBe(length === 2 ? 8192 : ours.byteLength)
      expect(ours.buffer.byteLength).toBe(theirs.buffer.byteLength)
    }
    for (const member of ['Deserializer', 'DefaultDeserializer', 'deserialize']) expect([member, v8RowNote(member)]).toEqual([member, ''])
    // A view the stream holds aligned is read in place by both, so nothing differs there.
    const aligned = nodeV8.serialize(new Uint16Array(100))
    const alignedOwn = Buffer.from(new Uint8Array(aligned).buffer, 0, aligned.length)
    const alignedTheirs = nodeV8.deserialize(alignedOwn) as Uint16Array
    const alignedOurs = shim.deserialize(alignedOwn) as Uint16Array
    expect([alignedOurs.buffer.byteLength, alignedOurs.byteOffset]).toEqual([alignedTheirs.buffer.byteLength, alignedTheirs.byteOffset])
  })

  it('v8 heap statistics are the page\'s figures, or zeros under a 2 GiB limit where it has none', async () => {
    const shim = (await import('../v8/v8.js')).default
    const { default: nodeV8 } = await import('node:v8')
    expect((globalThis.performance as { memory?: unknown }).memory).toBeUndefined()
    expect(shim.getHeapStatistics()).toMatchObject({ used_heap_size: 0, total_heap_size: 0, heap_size_limit: 2 ** 31 })
    expect(nodeV8.getHeapStatistics().used_heap_size).toBeGreaterThan(0)
    expect(shim.getHeapSpaceStatistics().filter((space) => space.space_used_size > 0)).toEqual([])
    expect(shim.getCppHeapStatistics('brief')).toMatchObject({ committed_size_bytes: 0, resident_size_bytes: 0, used_size_bytes: 0 })
  })

  it('v8.isStringOneByteRepresentation cannot see a string V8 holds in two bytes', async () => {
    const shim = (await import('../v8/v8.js')).default
    const { default: nodeV8 } = await import('node:v8')
    const sliced = ('\u0100' + 'a'.repeat(14)).slice(1)
    expect(nodeV8.isStringOneByteRepresentation(sliced)).toBe(false)
    expect(shim.isStringOneByteRepresentation(sliced)).toBe(true)
  })

  it('v8.GCProfiler records no collections, and the flag and snapshot-limit setters set nothing', async () => {
    const shim = (await import('../v8/v8.js')).default
    const profiler = new shim.GCProfiler()
    profiler.start()
    expect(Array.from({ length: 2e4 }, () => ({ filler: new Array(50) }))).toHaveLength(2e4)
    expect(profiler.stop()).toMatchObject({ version: 1, statistics: [] })
    expect(shim.setFlagsFromString('--no-such-flag')).toBeUndefined()
    expect(shim.setHeapSnapshotNearHeapLimit(1)).toBeUndefined()
  })

  it('trace_events enables categories and traces nothing', async () => {
    const shim = (await import('../polyfills/trace-events.js')).default
    const tracing = shim.createTracing({ categories: ['node.perf', 'v8'] })
    tracing.enable()
    expect(shim.getEnabledCategories()).toBe('node.perf,v8')
    tracing.disable()
    expect(shim.getEnabledCategories()).toBeUndefined()
  })
})

describe('cluster and inspector', () => {
  type Sess = { connect (): void, disconnect (): void, post (...args: unknown[]): void, on (name: string, listener: (message: { params: { type: string, args: Array<{ value: unknown }> } }) => void): unknown }
  const evaluate = (session: Sess, expression: string): { error?: string | undefined, result?: unknown } => {
    let answer: { error?: string | undefined, result?: unknown } | undefined
    session.post('Runtime.evaluate', { expression }, (error: { code?: string } | null, result?: unknown) => { answer = error === null ? { result } : { error: error.code } })
    return answer ?? { error: 'not answered' }
  }

  it('a page is the cluster\'s primary with Node\'s constants, and fork() with no entry module refuses by name', async () => {
    const nodeCluster = require('node:cluster') as { isPrimary: boolean, isMaster: boolean, isWorker: boolean, SCHED_NONE: number, SCHED_RR: number, _maxListeners: unknown }
    const { def } = await loadSurface('cluster')
    expect([def.isPrimary, def.isMaster, def.isWorker, def.SCHED_NONE, def.SCHED_RR, def._maxListeners]).toEqual([nodeCluster.isPrimary, nodeCluster.isMaster, nodeCluster.isWorker, nodeCluster.SCHED_NONE, nodeCluster.SCHED_RR, nodeCluster._maxListeners])
    // Node's default `exec` is process.argv[1]; a page has none, and the refusal names the way out.
    const { createPrimary } = await import('../cluster/primary.js')
    const page = createPrimary({ env: {}, argv: [], execArgv: [], platform: 'linux', nextTick: process.nextTick.bind(process) })
    expect(() => page.fork()).toThrow(/setupPrimary\(\{ exec: '\/worker\.js' \}\)/)
    expect(page.settings).toEqual({ args: [], exec: undefined, execArgv: [], silent: false })
  })

  it('a named import of settings is the object at load, and setupPrimary gives the cluster a new one', async () => {
    const { def, ns } = await loadSurface('cluster')
    const before = (ns as { settings: unknown }).settings
    ;(def.setupPrimary as (options: unknown) => void)({ exec: '/worker.js' })
    expect((ns as { settings: unknown }).settings).toBe(before)
    expect(def.settings).not.toBe(before)
    expect((def.settings as { exec: string }).exec).toBe('/worker.js')
  })

  it('inspector answers url, close and waitForDebugger as Node does with no inspector open, and open() refuses by name after Node\'s checks', async () => {
    const nodeInspector = (await import('node:inspector')).default as unknown as Record<string, (...args: unknown[]) => unknown>
    const { def } = await loadSurface('inspector') as unknown as { def: Record<string, (...args: unknown[]) => unknown> }
    expect([def.url!(), def.close!()]).toEqual([nodeInspector.url!(), nodeInspector.close!()])
    const caught = (run: () => unknown): unknown => { try { run(); return 'no throw' } catch (error) { return [(error as { code?: string }).code, (error as Error).message] } }
    expect(caught(() => def.waitForDebugger!())).toEqual(caught(() => nodeInspector.waitForDebugger!()))
    expect(caught(() => def.open!(70000))).toEqual(caught(() => nodeInspector.open!(70000)))
    expect(caught(() => def.open!(9229))).toMatchObject({ length: 2 })
    expect(() => def.open!(9229)).toThrow(/orivon-node-shim/)
  })

  it('Runtime.evaluate is an indirect eval: a let does not outlive its expression, where V8 keeps it for the next call', async () => {
    const nodeInspector = (await import('node:inspector')).default as unknown as { Session: new () => Sess }
    const { Session } = await import('../inspector/session.js')
    const [shim, real] = [new Session() as unknown as Sess, new nodeInspector.Session()]
    for (const session of [shim, real]) session.connect()
    try {
      // Two names: V8's session declares its let in the global scope this test's own page shares.
      evaluate(shim, 'let claimsKeptByShim = 5')
      evaluate(real, 'let claimsKeptByNode = 5')
      expect(evaluate(real, 'claimsKeptByNode')).toMatchObject({ result: { result: { type: 'number', value: 5 } } })
      expect(evaluate(shim, 'claimsKeptByShim')).toMatchObject({ result: { exceptionDetails: { text: 'Uncaught' } } })
    } finally {
      shim.disconnect()
      real.disconnect()
    }
  })

  it('an unknown method fails ERR_INSPECTOR_COMMAND as in Node, and the console reaches a session that enabled Runtime only from then on', async () => {
    const nodeInspector = (await import('node:inspector')).default as unknown as { Session: new () => Sess }
    const { Session } = await import('../inspector/session.js')
    const { console: inspectorConsole } = await import('../inspector/index.js')
    const sessions = [new Session() as unknown as Sess, new nodeInspector.Session()]
    for (const session of sessions) session.connect()
    try {
      const answers = sessions.map((session) => evaluateMethod(session, 'Nothing.here'))
      expect(answers[0]).toEqual(answers[1])
      const heard: unknown[] = []
      sessions[0]!.on('Runtime.consoleAPICalled', (message) => { heard.push([message.params.type, message.params.args.map((arg) => arg.value)]) })
      inspectorConsole.log('before')
      sessions[0]!.post('Runtime.enable')
      inspectorConsole.log('after', 1)
      expect(heard).toEqual([['log', ['after', 1]]])
    } finally {
      for (const session of sessions) session.disconnect()
    }
  })
})

function evaluateMethod (session: { post (...args: unknown[]): void }, method: string): unknown {
  let answer: unknown
  session.post(method, (error: { code?: string, message: string } | null) => { answer = error === null ? 'ok' : [error.code, error.message] })
  return answer
}

describe('domain follows what async_hooks reports, and a page reports less than Node', () => {
  const PROMISES = `
    const d = domain.create()
    d.run(() => {
      Promise.resolve().then(() => log('then carried', domain.active === d))
      ;(async () => { await null; log('await carried', domain.active === d) })()
    })`

  it('a promise continuation and an await carry the domain in Node, and in a page they do not', async () => {
    const node = domainInNode(PROMISES)
    const page = await domainInShim(PROMISES)
    expect([...node.log].sort()).toEqual(['await carried true', 'then carried true'])
    expect([...page.log].sort()).toEqual(['await carried false', 'then carried false'])
  })

  it('an error thrown from a timer\'s callback is thrown at whoever runs the timer, and no domain hears it', async () => {
    // The page's timers over a function the test runs by hand: what the callback throws leaves it, where Node hands it to process._fatalException.
    const callbacks: Array<() => void> = []
    const heard: string[] = []
    const thrown = await withDomainPage(async (page) => {
      const domain = (await import('../polyfills/domain.js')).default
      const d = domain.create()
      d.on('error', (e: Error) => heard.push(e.message))
      d.run(() => { globalThis.setTimeout(() => { throw new Error('from a timer') }, 1) })
      let error: unknown
      try { callbacks.at(-1)?.() } catch (e) { error = e }
      expect(page.crashes).toEqual([])
      return (error as Error | undefined)?.message
    }, 0, { setTimeout: (callback: () => void) => callbacks.push(callback), clearTimeout: () => {} })
    expect(thrown).toBe('from a timer')
    expect(heard).toEqual([])
    const node = domainInNode("const d = domain.create(); d.on('error', (e) => log('heard', e.message)); d.run(() => { setTimeout(() => { throw new Error('from a timer') }, 1) })")
    expect(node.log).toEqual(['heard from a timer'])
  })
})

describe('repl runs in the page\'s realm, and says so', () => {
  const lines = (input: string[], options: Record<string, unknown> = {}) => async ({ repl, input: stream, output, send }: ReplContext): Promise<void> => {
    repl.start({ input: stream, output, terminal: false, prompt: '> ', ...options })
    for (const line of input) await send(line + '\n')
  }

  it('a var and a let outlive their lines, as in Node', async () => {
    const session = lines(['var keptVar = 1', 'let keptLet = 2', 'keptVar', 'keptLet'])
    expect((await replInShim(session)).out).toBe((await replInNode(session)).out)
  })

  it('with useGlobal, a second let of a name is refused by Node only', async () => {
    const session = lines(['let twice = 1', 'let twice = 3', 'twice'], { useGlobal: true })
    expect((await replInNode(session)).out).toContain('already been declared')
    expect((await replInShim(session)).out).toBe('> undefined\n> undefined\n> 1\n> ')
  })

  it('a strict var prints its value in the page only', async () => {
    const session = async (context: ReplContext): Promise<void> => { await lines(['var strictKept = 7'], { replMode: context.repl.REPL_MODE_STRICT })(context) }
    expect((await replInNode(session)).out).toBe('> undefined\n> ')
    expect((await replInShim(session)).out).toBe('> 7\n> ')
  })

  it('global is not the globalThis of the code in the page', async () => {
    const session = lines(['global === globalThis'])
    expect((await replInNode(session)).out).toBe('> true\n> ')
    expect((await replInShim(session)).out).toBe('> false\n> ')
  })

  it('an error a timer throws is printed by Node only', async () => {
    const page: unknown[] = []
    const take = (error: unknown): void => { page.push(error) }
    const session = lines(['setTimeout(() => { throw new Error("from a timer") }, 0), 1', '2'])
    expect((await replInNode(session)).out).toContain('Uncaught Error: from a timer')
    const others = process.listeners('uncaughtException')
    process.removeAllListeners('uncaughtException')
    process.on('uncaughtException', take)
    try {
      expect((await replInShim(session)).out).toBe('> 1\n> 2\n> ')
    } finally {
      process.removeListener('uncaughtException', take)
      for (const listener of others) process.on('uncaughtException', listener)
    }
    expect(page).toHaveLength(1)
  })
})

describe('node:test and node:test/reporters', () => {
  it('node:test has all of Node\'s 15 names in Node\'s order', async () => {
    const { def } = await loadSurface('test')
    const nodeTest = require('node:test') as Record<string, unknown>
    const have = Object.keys(def).filter((name) => name !== 'default')
    expect(have).toEqual(Object.keys(nodeTest))
    expect(have).toHaveLength(15)
    expect(typeof def.mock).toBe('object')
  })

  it('every one of the 15 names has the type Node\'s has, and snapshot its two functions', async () => {
    const { def } = await loadSurface('test')
    const nodeTest = require('node:test') as { snapshot: object }
    for (const name of Object.keys(nodeTest)) expect(typeof def[name], name).toBe(typeof (nodeTest as Record<string, unknown>)[name])
    const snapshot = def.snapshot as Record<string, unknown>
    expect(Object.keys(snapshot)).toEqual(Object.keys(nodeTest.snapshot))
    expect(typeof snapshot.setDefaultSnapshotSerializers).toBe('function')
    expect(typeof snapshot.setResolveSnapshotPath).toBe('function')
    expect(() => (snapshot.setResolveSnapshotPath as (fn: unknown) => void)('x')).toThrow('The "fn" argument must be of type function. Received type string (\'x\')')
  })

  it('mock has fn, method, property and timers, and module refuses by name', async () => {
    const { def } = await loadSurface('test')
    const mock = def.mock as { fn: unknown, method: unknown, getter: unknown, setter: unknown, property: unknown, reset: unknown, restoreAll: unknown, timers: { enable: unknown, tick: unknown, runAll: unknown, setTime: unknown, reset: unknown }, module: () => unknown }
    for (const name of ['fn', 'method', 'getter', 'setter', 'property', 'reset', 'restoreAll'] as const) expect(typeof mock[name]).toBe('function')
    for (const name of ['enable', 'tick', 'runAll', 'setTime', 'reset'] as const) expect(typeof mock.timers[name]).toBe('function')
    expect(() => mock.module()).toThrow(/mock\.module\(\) hooks the module loader/)
  })

  it('run refuses by name: a page starts no process per test file', async () => {
    const { def } = await loadSurface('test')
    expect(() => (def.run as () => unknown)()).toThrow(/test\.run\(\) starts a process per test file/)
  })

  it('node:test/reporters has the five reporters in Node\'s order', async () => {
    const { def } = await loadSurface('test/reporters')
    expect(Object.keys(def)).toEqual(Object.keys(require('node:test/reporters') as object))
  })
})

/** The row of `zlib` in support.json that lists `member`. */
function zlibRow (member: string): SupportTableRow {
  const table = JSON.parse(readFileSync(nodeFileURLToPath(new URL('../support.json', import.meta.url)), 'utf8')) as SupportTable
  const row = table.modules.find((module) => module.runtime === 'node' && module.name === 'zlib')?.rows.find((candidate) => candidate.members.includes(member))
  if (row === undefined) throw new Error(`support.json has no zlib row for ${member}`)
  return row
}

describe('the zlib rows', () => {
  it('Brotli streams: a decompressor with rejectGarbageAfterEnd emits its events in Node\'s order, and the six names are full', async () => {
    const shim = (await import('../polyfills/zlib.js')).default as unknown as typeof nodeZlib
    const sequence = async (zlib: typeof nodeZlib): Promise<string[]> => {
      const stream = zlib.createBrotliDecompress({ rejectGarbageAfterEnd: true } as never)
      const seen: string[] = []
      stream.resume()
      for (const event of ['finish', 'end', 'error', 'close'] as const) stream.on(event, () => seen.push(event))
      stream.end(Buffer.concat([nodeZlib.brotliCompressSync('hello'), Buffer.from('junk')]))
      await sleep(150)
      return seen
    }
    expect(await sequence(nodeZlib)).toEqual(['error', 'close'])
    expect(await sequence(shim)).toEqual(['error', 'close'])
    for (const name of ['BrotliCompress', 'BrotliDecompress', 'createBrotliCompress', 'createBrotliDecompress', 'brotliCompress', 'brotliDecompress']) {
      const row = zlibRow(name)
      expect(row.level, name).toBe('full')
      expect(row.note, name).toBe('')
    }
  })

  it('Zstd: a decompressor with rejectGarbageAfterEnd emits its events in Node\'s order, and a late-compiling host reports a refused option at the first write, and the row says so', async () => {
    const shim = (await import('../polyfills/zlib.js')).default as unknown as typeof nodeZlib
    const sequence = async (zlib: typeof nodeZlib): Promise<string[]> => {
      const stream = zlib.createZstdDecompress({ rejectGarbageAfterEnd: true } as never)
      const seen: string[] = []
      stream.resume()
      for (const event of ['finish', 'end', 'error', 'close'] as const) stream.on(event, () => seen.push(event))
      stream.end(Buffer.concat([nodeZlib.zstdCompressSync('hello'), Buffer.from('junk')]))
      await sleep(150)
      return seen
    }
    expect(await sequence(nodeZlib)).toEqual(['error', 'close'])
    expect(await sequence(shim)).toEqual(['error', 'close'])

    // A parameter the library refuses: Node throws from the constructor; a host that refuses a synchronous compile gives an `error` event at the first write.
    const refused = { params: { 101: 99 } }
    let thrown: (Error & { code?: string }) | undefined
    try { new nodeZlib.ZstdCompress(refused as never) } catch (error) { thrown = error as Error }
    expect(thrown?.code).toBe('ERR_ZLIB_INITIALIZATION_FAILED')
    const RealModule = WebAssembly.Module
    vi.resetModules()
    ;(WebAssembly as unknown as { Module: unknown }).Module = function (): never { throw new RangeError('WebAssembly.Compile is disallowed on the main thread') }
    try {
      const late = (await import('../polyfills/zlib.js')).default as unknown as typeof nodeZlib
      let constructed: unknown
      expect(() => { constructed = new late.ZstdCompress(refused as never) }).not.toThrow()
      const error = await new Promise<Error & { code?: string }>((resolve) => {
        ;(constructed as nodeZlib.ZstdCompress).on('error', resolve)
        ;(constructed as nodeZlib.ZstdCompress).write('x')
      })
      expect(error.code).toBe('ERR_ZLIB_INITIALIZATION_FAILED')
    } finally {
      ;(WebAssembly as unknown as { Module: unknown }).Module = RealModule
    }

    for (const name of ['ZstdCompress', 'ZstdDecompress', 'createZstdCompress', 'createZstdDecompress', 'zstdCompress', 'zstdDecompress', 'zstdCompressSync', 'zstdDecompressSync']) {
      const row = zlibRow(name)
      expect(row.level, name).toBe('different')
      expect(row.note, name).toContain('`error` event at its first write, where Node throws ERR_ZLIB_INITIALIZATION_FAILED from the constructor')
      expect(row.note, name).not.toContain('rejectGarbageAfterEnd')
    }
  })

  it('the 28 names of the gzip, deflate, inflate, raw and unzip families differ from Node in each way their row lists', async () => {
    const shim = (await import('../polyfills/zlib.js')).default as unknown as typeof nodeZlib
    const failure = (run: () => unknown): { name: string, code: unknown, message: string } | 'no error' => {
      try { run(); return 'no error' } catch (error) { const e = error as Error & { code?: unknown }; return { name: e.name, code: e.code, message: e.message } }
    }
    const big = nodeZlib.gzipSync(Buffer.alloc(100_000))

    // maxOutputLength is ignored, in the Sync and the callback forms.
    expect(failure(() => nodeZlib.gunzipSync(big, { maxOutputLength: 100 }))).toMatchObject({ name: 'RangeError', code: 'ERR_BUFFER_TOO_LARGE' })
    expect(failure(() => shim.gunzipSync(big, { maxOutputLength: 100 }))).toBe('no error')
    expect(shim.gunzipSync(big, { maxOutputLength: 100 }).length).toBe(100_000)
    const called = async (zlib: typeof nodeZlib): Promise<string> => await new Promise((resolve) => {
      zlib.gunzip(big, { maxOutputLength: 100 }, (error, result) => resolve(error === null ? `ok ${String(result.length)}` : String((error as { code?: string }).code)))
    })
    expect(await called(nodeZlib)).toBe('ERR_BUFFER_TOO_LARGE')
    expect(await called(shim)).toBe('ok 100000')

    // `info` returns the bytes alone, and bytesWritten reads undefined.
    const nodeInfo = nodeZlib.gzipSync('abc', { info: true }) as unknown as { buffer: Buffer, engine: { bytesWritten: number } }
    expect(Object.keys(nodeInfo)).toEqual(['buffer', 'engine'])
    expect(nodeInfo.engine.bytesWritten).toBe(3)
    const shimInfo = shim.gzipSync('abc', { info: true } as never) as unknown as Uint8Array
    expect(Object.keys(shimInfo).includes('buffer')).toBe(false)
    expect(shimInfo.length).toBeGreaterThan(0)
    const written = async (zlib: typeof nodeZlib): Promise<unknown> => await new Promise((resolve) => {
      const stream = zlib.createGzip()
      stream.on('data', () => {})
      stream.on('end', () => resolve(stream.bytesWritten))
      stream.end('hello world')
    })
    expect(await written(nodeZlib)).toBe(11)
    expect(await written(shim)).toBeUndefined()

    // params(level, strategy, cb) never calls back and throws `deflateParams Not supported` as an uncaught error.
    const params = async (zlib: typeof nodeZlib): Promise<string> => {
      const listeners = process.listeners('uncaughtException')
      process.removeAllListeners('uncaughtException')
      try {
        return await new Promise((resolve) => {
          process.once('uncaughtException', (error) => resolve(`uncaught ${error.message}`))
          const stream = zlib.createDeflate()
          stream.on('data', () => {})
          stream.params(1, 0, () => resolve('called back'))
          setTimeout(() => resolve('never called back'), 300)
        })
      } finally {
        process.removeAllListeners('uncaughtException')
        for (const listener of listeners) process.on('uncaughtException', listener)
      }
    }
    expect(await params(nodeZlib)).toBe('called back')
    expect(await params(shim)).toBe('uncaught deflateParams Not supported')

    // An option out of range is a plain Error with no code and the package's wording; a number for the buffer is a TypeError with no code.
    for (const [options, wording] of [[{ level: 99 }, 'Invalid compression level: 99'], [{ chunkSize: 10 }, 'Invalid chunk size: 10'], [{ windowBits: 99 }, 'Invalid windowBits: 99'], [{ strategy: 99 }, 'Invalid strategy: 99']] as const) {
      expect(failure(() => nodeZlib.deflateSync('a', options)), JSON.stringify(options)).toMatchObject({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE' })
      expect(failure(() => shim.deflateSync('a', options)), JSON.stringify(options)).toEqual({ name: 'Error', code: undefined, message: wording })
    }
    expect(failure(() => nodeZlib.deflateSync(42 as never))).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
    expect(failure(() => shim.deflateSync(42 as never))).toEqual({ name: 'TypeError', code: undefined, message: 'Not a string or buffer' })

    // Zero padding after a gzip member is ignored by Node and refused here.
    const padded = Buffer.concat([nodeZlib.gzipSync('hello gzip'), Buffer.alloc(8)])
    expect(nodeZlib.gunzipSync(padded).toString()).toBe('hello gzip')
    expect(failure(() => shim.gunzipSync(padded))).toMatchObject({ code: 'Z_DATA_ERROR', message: 'incorrect header check' })

    // The stream classes have no ZlibBase in the chain.
    const chain = (value: object): string[] => {
      const names: string[] = []
      for (let at = Object.getPrototypeOf(value) as object | null; at !== null; at = Object.getPrototypeOf(at) as object | null) names.push(at.constructor.name)
      return names
    }
    expect(chain(nodeZlib.createGzip()).slice(0, 3)).toEqual(['Gzip', 'Zlib', 'ZlibBase'])
    expect(chain(shim.createGzip()).includes('ZlibBase')).toBe(false)

    // The events of a gunzip stream, on good input (Node's) and on garbage (no 'close' after the 'error').
    const events = async (zlib: typeof nodeZlib, input: Buffer): Promise<string> => {
      const stream = zlib.createGunzip()
      const seen: string[] = []
      stream.on('data', () => {})
      for (const event of ['finish', 'end', 'close'] as const) stream.on(event, () => seen.push(event))
      stream.on('error', () => seen.push('error'))
      stream.end(input)
      await sleep(200)
      return seen.join(',')
    }
    expect(await events(nodeZlib, nodeZlib.gzipSync('hello'))).toBe('finish,end,close')
    expect(await events(shim, nodeZlib.gzipSync('hello'))).toBe('finish,end,close')
    expect(await events(nodeZlib, Buffer.from('garbage garbage'))).toBe('error,close')
    expect(await events(shim, Buffer.from('garbage garbage'))).toBe('error')

    const names = ['Deflate', 'DeflateRaw', 'Gunzip', 'Gzip', 'Inflate', 'InflateRaw', 'Unzip', 'createDeflate', 'createDeflateRaw', 'createGunzip', 'createGzip', 'createInflate', 'createInflateRaw', 'createUnzip', 'deflate', 'deflateRaw', 'gunzip', 'gzip', 'inflate', 'inflateRaw', 'unzip', 'deflateSync', 'deflateRawSync', 'gunzipSync', 'gzipSync', 'inflateSync', 'inflateRawSync', 'unzipSync']
    expect(names).toHaveLength(28)
    for (const name of names) {
      const row = zlibRow(name)
      expect(row.level, name).toBe('different')
      for (const said of ['`maxOutputLength` is ignored', '`bytesWritten` reads `undefined`', '`deflateParams Not supported`', 'no `code`', 'Zero bytes after a gzip member', '`ZlibBase`', 'emits `error` and no `close`']) expect(row.note, `${name}: ${said}`).toContain(said)
    }
  })
})

/**
 * The cases of the import() claim, run in a fresh Node: each calls `import()` of a data: module through one entry point of
 * Node's `vm` and of the shim's (bundled beside it), with and without an `importModuleDynamically` callback, and prints
 * what each settled to and how often its callback was called.
 */
const IMPORT_RUNNER = `
import nodeVm from 'node:vm'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const { vm: shimVm } = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'vm-bundle.mjs')).href)
const call = 'import(' + JSON.stringify('data:text/javascript,export default "MODULE"') + ')'
const evalCall = 'eval(' + JSON.stringify(call) + ')'
const viaFunction = 'Function(' + JSON.stringify('return ' + call) + ')()'
const settle = async (run) => {
  try { return 'loaded ' + String((await run()).default) } catch (error) { return 'rejected ' + (error.code ?? String(error)) }
}
const cases = [
  ['runInThisContext', (vm) => vm.runInThisContext(call)],
  ['runInThisContext with a callback', (vm, callback) => vm.runInThisContext(call, { importModuleDynamically: callback })],
  ['Script#runInThisContext with a callback', (vm, callback) => new vm.Script(call, { importModuleDynamically: callback }).runInThisContext()],
  ['compileFunction', (vm) => vm.compileFunction('return ' + call)()],
  ['compileFunction with a callback', (vm, callback) => vm.compileFunction('return ' + call, [], { importModuleDynamically: callback })()],
  ['compileFunction with parsingContext', (vm) => vm.compileFunction('return ' + call, [], { parsingContext: vm.createContext({}) })()],
  ['compileFunction with parsingContext and a callback', (vm, callback) => vm.compileFunction('return ' + call, [], { parsingContext: vm.createContext({}), importModuleDynamically: callback })()],
  ['a context script', (vm) => vm.runInNewContext(call)],
  ['a context script with a callback', (vm, callback) => vm.runInNewContext(call, {}, { importModuleDynamically: callback })],
  ['eval text in a context', (vm) => vm.runInNewContext(evalCall)],
  ['eval text in a context with a callback', (vm, callback) => vm.runInNewContext(evalCall, {}, { importModuleDynamically: callback })],
  ['a function the context\\'s Function makes', (vm) => vm.runInNewContext(viaFunction)],
  ['a function the context\\'s Function makes, with a callback', (vm, callback) => vm.runInNewContext(viaFunction, {}, { importModuleDynamically: callback })],
  ['the main-context loader', (vm) => vm.runInNewContext(call, {}, { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })]
]
// Node's cases first: once the page's own loader has loaded a module, Node answers the same call differently.
const results = cases.map(([label]) => ({ label, node: '', shim: '', nodeCalls: 0, shimCalls: 0 }))
for (const [index, [, run]] of cases.entries()) {
  results[index].node = await settle(() => run(nodeVm, () => { results[index].nodeCalls++; return { default: 'CALLBACK' } }))
}
for (const [index, [, run]] of cases.entries()) {
  results[index].shim = await settle(() => run(shimVm, () => { results[index].shimCalls++; return { default: 'CALLBACK' } }))
}
console.log(JSON.stringify(results))
`

/** The note of the row of support.json that holds `member` of `vm`. */
function vmNote (member: string): string {
  const table = JSON.parse(readFileSync(new URL('../support.json', import.meta.url), 'utf8')) as { modules: Array<{ name: string, rows: Array<{ members: string[], note: string }> }> }
  const row = table.modules.find((module) => module.name === 'vm')?.rows.find((candidate) => candidate.members.includes(member))
  if (row === undefined) throw new Error(`support.json has no vm row for ${member}`)
  return row.note
}

/** The part of a docs page that starts with `start` and ends at a line break (a table row) or a blank line (a paragraph), on one line. */
function pageLine (path: string, start: string): string {
  const text = readFileSync(new URL(path, import.meta.url), 'utf8')
  const from = text.indexOf(start)
  if (from < 0 || (from > 0 && text[from - 1] !== '\n')) throw new Error(`${path} has no line or paragraph starting ${start}`)
  const end = path.endsWith('README.md') ? text.indexOf('\n\n', from) : text.indexOf('\n', from)
  return text.slice(from, end < 0 ? undefined : end).replace(/\s+/g, ' ')
}

/** The places that state what a vm context finds by name, each with the line a reader meets there. */
function vmContextStatements (): Record<string, string> {
  return {
    'support.json': vmNote('createContext'),
    'table-3g': pageLine('../../../docs/compatibility/table-3g-running-code.md', '| `vm.createContext`'),
    'table-2a': pageLine('../../../docs/compatibility/table-2a-node-modules.md', '| `vm` |'),
    'polyfills/README': pageLine('../polyfills/README.md', '**A `vm` context is a scope')
  }
}

describe('what a vm context reads from the page, and where its import() goes', () => {
  it('a property of the page\'s global reads as undefined in a context where Node throws, and a page script\'s top-level let, const and class are found by name', async () => {
    const shim = await import('../polyfills/vm.js')
    const nodeVm = await import('node:vm')
    const page = globalThis as Record<string, unknown>
    page.vmClaimProperty = 'PROPERTY'
    // A script, not eval text: its top-level bindings join the global lexical record and are no property of the global.
    nodeVm.runInThisContext('const vmClaimConst = "CONST"; let vmClaimLet = "LET"; class VmClaimClass { static tag = "CLASS" }')
    try {
      expect([page.vmClaimConst, page.vmClaimLet, page.VmClaimClass]).toEqual([undefined, undefined, undefined])
      for (const name of ['vmClaimProperty', 'fetch', 'process']) {
        expect(shim.runInNewContext(name), name).toBeUndefined()
        expect(shim.runInNewContext(`typeof ${name}`), name).toBe('undefined')
        expect(() => nodeVm.runInNewContext(name), name).toThrow(expect.objectContaining({ name: 'ReferenceError', message: `${name} is not defined` }))
        expect(nodeVm.runInNewContext(`typeof ${name}`), name).toBe('undefined')
      }
      expect(shim.runInNewContext('vmClaimConst')).toBe('CONST')
      expect(shim.runInNewContext('vmClaimLet')).toBe('LET')
      expect(shim.runInNewContext('VmClaimClass.tag')).toBe('CLASS')
      expect(shim.runInNewContext('typeof vmClaimConst')).toBe('string')
      for (const name of ['vmClaimConst', 'vmClaimLet', 'VmClaimClass']) {
        expect(() => nodeVm.runInNewContext(name), name).toThrow(expect.objectContaining({ name: 'ReferenceError', message: `${name} is not defined` }))
        expect(nodeVm.runInNewContext(`typeof ${name}`), name).toBe('undefined')
      }
    } finally {
      delete page.vmClaimProperty
    }
    for (const [place, text] of Object.entries(vmContextStatements())) {
      expect(text, place).toContain('is a property of the page\'s global')
      expect(text, place).toContain('reads as `undefined`')
      expect(text, place).toContain('Node throws ReferenceError')
      expect(text, place).toContain('top-level `let`, `const` or `class` of a page script is found by name')
    }
  })

  it('an import() in code vm runs goes to the page\'s own loader or asks the callback, where Node 24 without the flag rejects', async () => {
    // The page's own loader is the one of the engine's host that runs the shim, so the cases run in a fresh Node on a bundle
    // built as an app's is: under this test runner the host loads nothing from a string.
    const MISSING = 'rejected ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING'
    const FLAG = 'rejected ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG'
    const expected: Record<string, [node: string, shim: string]> = {
      'runInThisContext': [MISSING, 'loaded MODULE'],
      'runInThisContext with a callback': [FLAG, 'loaded MODULE'],
      'Script#runInThisContext with a callback': [FLAG, 'loaded MODULE'],
      'compileFunction': [MISSING, 'loaded MODULE'],
      'compileFunction with a callback': [FLAG, 'loaded MODULE'],
      'compileFunction with parsingContext': [MISSING, MISSING],
      'compileFunction with parsingContext and a callback': [FLAG, 'loaded CALLBACK'],
      'a context script': [MISSING, MISSING],
      'a context script with a callback': [FLAG, 'loaded CALLBACK'],
      'eval text in a context': [MISSING, 'loaded MODULE'],
      'eval text in a context with a callback': [FLAG, 'loaded MODULE'],
      'a function the context\'s Function makes': [MISSING, 'loaded MODULE'],
      'a function the context\'s Function makes, with a callback': [FLAG, 'loaded MODULE'],
      'the main-context loader': ['loaded MODULE', 'rejected']
    }
    const directory = mkdtempSync(join(nodeOs.tmpdir(), 'vm-import-'))
    let results: Array<{ label: string, node: string, shim: string, nodeCalls: number, shimCalls: number }>
    try {
      const built = await esbuild.build({
        stdin: { contents: "import vm from 'vm'\nexport { vm }", resolveDir: join(dirname(fileURLToPath(import.meta.url)), '../../..'), sourcefile: 'vm-entry.js', loader: 'js' },
        bundle: true, platform: 'node', format: 'esm', write: false, plugins: [orivonShimPlugin()], logLevel: 'silent'
      })
      writeFileSync(join(directory, 'vm-bundle.mjs'), built.outputFiles[0]?.text ?? '')
      writeFileSync(join(directory, 'run.mjs'), IMPORT_RUNNER)
      const ran = spawnSync(process.execPath, ['--no-warnings', join(directory, 'run.mjs')], { encoding: 'utf8', timeout: 120_000 })
      expect(ran.stderr).toBe('')
      results = JSON.parse(ran.stdout) as typeof results
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
    expect(results.map((result) => result.label)).toEqual(Object.keys(expected))
    for (const result of results) {
      const [node, shim] = expected[result.label] as [string, string]
      expect(result.node, `Node: ${result.label}`).toBe(node)
      expect(result.shim, `shim: ${result.label}`).toMatch(shim === 'rejected' ? /^rejected / : new RegExp(`^${shim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))
      expect(result.nodeCalls, `Node calls the callback: ${result.label}`).toBe(0)
      expect(result.shimCalls, `shim calls the callback: ${result.label}`).toBe(shim === 'loaded CALLBACK' ? 1 : 0)
    }
    const statements = {
      'support.json Script row': vmNote('Script'),
      'support.json compileFunction row': vmNote('compileFunction'),
      'support.json createContext row': vmNote('createContext'),
      'table-3g compileFunction row': pageLine('../../../docs/compatibility/table-3g-running-code.md', '| `vm.runInThisContext`'),
      'table-3g createContext row': pageLine('../../../docs/compatibility/table-3g-running-code.md', '| `vm.createContext`')
    }
    for (const [place, text] of Object.entries(statements)) {
      expect(text, place).toContain('--experimental-vm-modules')
      expect(text, place).toContain('ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING')
      expect(text, place).toContain('page\'s own loader')
    }
    expect(statements['support.json createContext row']).toContain('ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG')
    expect(statements['table-3g createContext row']).toContain('ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG')
    expect(statements['support.json Script row']).toContain('ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG')
    expect(statements['support.json compileFunction row']).toContain('with `parsingContext` it asks the callback')
    expect(statements['table-3g compileFunction row']).toContain('with `parsingContext` it asks the callback')
  })

  it('codeGeneration { wasm: false } is accepted and stops nothing, where Node refuses to compile WebAssembly in the context', async () => {
    const shim = await import('../polyfills/vm.js')
    const nodeVm = await import('node:vm')
    const compile = 'new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])) instanceof WebAssembly.Module'
    const options = { contextCodeGeneration: { wasm: false } }
    expect(() => nodeVm.runInNewContext(compile, {}, options)).toThrow(expect.objectContaining({ name: 'CompileError', message: expect.stringContaining('Wasm code generation disallowed by embedder') }))
    expect(() => nodeVm.runInContext(compile, nodeVm.createContext({}, { codeGeneration: { wasm: false } }))).toThrow(expect.objectContaining({ name: 'CompileError' }))
    expect(shim.runInNewContext(compile, {}, options)).toBe(true)
    expect(shim.runInContext(compile, shim.createContext({}, { codeGeneration: { wasm: false } }))).toBe(true)
    // Strings are stopped, by name, in the same option.
    expect(() => shim.runInNewContext('eval("1")', {}, { contextCodeGeneration: { strings: false } })).toThrow(/Code generation from strings disallowed/)
    for (const [place, text] of Object.entries(vmContextStatements())) {
      if (place === 'polyfills/README') continue
      expect(text, place).toContain('`{ wasm: false }` is accepted and stops nothing')
      expect(text, place).toContain('`new WebAssembly.Module` still compiles')
      expect(text, place).toContain('Node throws a `CompileError`')
    }
  })
})

describe('node:sqlite constructors', () => {
  // The three constructors are bound functions (sqlite/shape.ts). V8 prints a bound function without a name and takes
  // `instanceof` from its target, so both differ from Node's native constructors, which the rows of the three name.
  type Constructor = (new (...args: never[]) => object) & { prototype: object }
  type Side = { DatabaseSync: Constructor & (new (path: string) => { prepare (sql: string): object, createSession (): object }), StatementSync: Constructor, Session: Constructor }
  // Both come from the module registry as it stands: an earlier case of this file resets it, and an engine loaded
  // into the registry before the reset is not the one a module imported after it reads.
  const sides = async (): Promise<Array<[string, Side]>> => {
    const { loadTestEngine } = await import('../sqlite/tests/support/engine.js')
    await loadTestEngine()
    return [['this module', await import('../sqlite/index.js') as unknown as Side], ['node:sqlite', nodeSqlite as unknown as Side]]
  }

  it('each prints as a native function, with no name where Node prints it', async () => {
    const [[, mine], [, node]] = await sides() as [[string, Side], [string, Side]]
    for (const name of ['DatabaseSync', 'StatementSync', 'Session'] as const) {
      expect(String(node[name])).toBe(`function ${name}() { [native code] }`)
      expect(String(mine[name])).toBe('function () { [native code] }')
      expect(mine[name].name).toBe(name)
    }
  })

  it('`instanceof` reads the prototype each had when the module loaded, where Node reads the current one', async () => {
    const results: Record<string, boolean[]> = {}
    for (const [label, side] of await sides()) {
      const database = new side.DatabaseSync(':memory:')
      const made: Record<string, object> = { DatabaseSync: database, StatementSync: database.prepare('select 1'), Session: database.createSession() }
      results[label] = []
      for (const name of ['DatabaseSync', 'StatementSync', 'Session'] as const) {
        const constructor = side[name]
        const kept = constructor.prototype
        const before = made[name] instanceof constructor
        constructor.prototype = {}
        try {
          results[label]!.push(before, made[name] instanceof constructor)
        } finally {
          constructor.prototype = kept
        }
      }
    }
    expect(results['node:sqlite']).toEqual([true, false, true, false, true, false])
    expect(results['this module']).toEqual([true, true, true, true, true, true])
  })
})
