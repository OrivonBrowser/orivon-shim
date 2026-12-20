// The facts behind the rows of support.json that say something a presence check cannot: where a member works but
// not as Node's does, and what close() does with the port. Each case runs the shim's module and, where Node
// answers differently, Node's own `node:` module beside it, so the row is held to a measured difference.
// support-table.test.ts holds every row to the module's shape; the module's own tests hold the rest.

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { EventEmitter as NodeEmitter, once } from 'node:events'
import { connect, createServer as createRealServer, type Server as RealServer } from 'node:net'
import { format as nodeFormat, inspect as nodeInspect, types as nodeTypes } from 'node:util'
import { pathToFileURL as nodePathToFileURL } from 'node:url'
import nodeAssert from 'node:assert'
import nodeOs from 'node:os'
import nodePath from 'node:path'
import { StringDecoder as NodeStringDecoder } from 'node:string_decoder'
import { setTimeout as nodeSleep } from 'node:timers/promises'
import { randomFillSync as nodeRandomFillSync } from 'node:crypto'
import { constants as nodeBufferConstants } from 'node:buffer'
import { afterEach, describe, expect, it } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../globals.js'
import { createServerFactory } from '../net/server.js'
import { createServer as createHttpServer, kListen } from '../http/server.js'
import { listenViaRealSocket } from './support/real-tcp-listen.js'
import { fetchFrom, rawExchange, stopServers } from './support/http-server-harness.js'
import { pageStream } from './support/page-stream.js'
import { loadSurface } from './support/support-surface.js'
import { inNode as replInNode, inShim as replInShim, type Context as ReplContext } from '../repl/tests/repl-support.js'
import { inNode as domainInNode, inShim as domainInShim, withPage as withDomainPage } from '../polyfills/tests/domain-support.js'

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

  it('util.format and util.inspect print a plain object, an array and a Map differently', async () => {
    const shim = await import('../polyfills/util.js')
    expect(shim.format('%s %s', { a: 1 }, [1, 2])).toBe('[object Object] 1,2')
    expect(nodeFormat('%s %s', { a: 1 }, [1, 2])).not.toBe('[object Object] 1,2')
    expect(shim.inspect(new Map([[1, 2]]))).toBe('{}')
    expect(nodeInspect(new Map([[1, 2]]))).toBe('Map(1) { 1 => 2 }')
    expect((shim.inspect as unknown as { custom?: unknown }).custom).toBeUndefined()
  })

  it('util/types answers differently for an async generator, a look-alike error and a Proxy', async () => {
    const shim = await import('../polyfills/util-types.js')
    const types = (shim.default ?? shim) as typeof nodeTypes
    async function * gen (): AsyncGenerator<number> { yield 1 }
    expect(types.isAsyncFunction(gen)).toBe(false)
    expect(nodeTypes.isAsyncFunction(gen)).toBe(true)
    expect(types.isNativeError(Object.create(Error.prototype))).toBe(true)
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

  it('EventEmitter words the error of an unheard \'error\' event with util.inspect, which writes many values otherwise than Node, and its row names each', async () => {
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
    // Each value, with the words the row uses for it.
    const differing: Array<[string, unknown]> = [
      ['a string holding a single quote', 'can\'t connect'],
      ['a string holding both kinds of quote', 'it\'s "quoted"'],
      ['`-0`', -0],
      ['a bigint', 10n],
      ['a symbol', Symbol('s')],
      ['a `Date`', new Date(0)],
      ['a `Map`', new Map([[1, 2]])],
      ['a `Set`', new Set([1])],
      ['a typed array', new Uint8Array([1, 2])],
      ['a boxed primitive', new Number(1)],
      ['an object with no prototype', Object.assign(Object.create(null) as object, { a: 1 })],
      ['an object with symbol keys', { [Symbol('k')]: 1 }],
      ['a cycle', cycle],
      ['a `Promise`', Promise.resolve(1)],
      ['a `WeakMap`', new WeakMap()],
      ['a class instance', new Plain()],
      ['a class itself', class Itself {}],
      ['an anonymous function', () => 1],
      ['an array of more than 6 numbers', [1, 2, 3, 4, 5, 6, 7, 8]]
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
    const equal: Array<[string, unknown]> = [
      ['a string with no single quote', 'say "hi"'],
      ['a number but `-0`', -5],
      ['a boolean', true],
      ['`null`', null],
      ['`undefined`', undefined],
      ['a regular expression', /x/g],
      ['a named function', function named () {}],
      ['a short plain object or array', { a: [1, 'b', null] }]
    ]
    for (const [words, value] of equal) {
      expect([words, emitted(ShimEmitter as never, value).message]).toEqual([words, emitted(NodeEmitter as never, value).message])
      expect([words, note.includes(words)]).toEqual([words, true])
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

  it('assert passes three checks Node fails', async () => {
    const shim = (await import('../polyfills/assert.js')).default as unknown as typeof nodeAssert
    const pairs: Array<[string, () => void, () => void]> = [
      ['match(5, /5/)', () => shim.match(5 as never, /5/), () => nodeAssert.match(5 as never, /5/)],
      ['throws with another message', () => shim.throws(() => { throw new Error('abd') }, new Error('abc')), () => nodeAssert.throws(() => { throw new Error('abd') }, new Error('abc'))],
      ['deepStrictEqual of two URLs', () => shim.deepStrictEqual(new URL('http://a'), new URL('http://b')), () => nodeAssert.deepStrictEqual(new URL('http://a'), new URL('http://b'))]
    ]
    for (const [, shimCall, nodeCall] of pairs) {
      expect(shimCall).not.toThrow()
      expect(nodeCall).toThrow()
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
    expect([module.isBuiltin('electron'), module.isBuiltin('node:no-such-builtin-a'), module.isBuiltin('node:sqlite'), module.isBuiltin('sqlite')]).toEqual([true, false, true, false])
  })

  it('vm.isContext is always false, and ChildProcess cannot be constructed', async () => {
    const vm = await import('../polyfills/vm.js')
    expect(vm.isContext({})).toBe(false)
    const { def } = await loadSurface('child_process')
    expect(() => new (def.ChildProcess as new () => unknown)()).toThrow(TypeError)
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

  it('process.exitCode takes what Node accepts and refuses what it refuses, in Node\'s words', () => {
    // The same assignments, as text so both sides run the same lines: the value read back, or the error's code and message.
    const attempts = ['2', "'4'", '1.5', "'x'", '-1', '2 ** 40', '2 ** 31', 'null', 'true', '({})', "''", "' 7 '", '256', 'NaN', 'Infinity', "'0x10'", 'undefined', '[3]']
    const body = `const out = []; for (const text of ${JSON.stringify(attempts)}) { try { process.exitCode = eval(text); out.push(process.exitCode) } catch (error) { out.push(error.name + ' [' + error.code + ']: ' + error.message) } } process.exitCode = undefined; return out`
    const node = spawnSync(process.execPath, ['-e', `console.log(JSON.stringify((() => {${body}})()))`], { encoding: 'utf8' })
    const target: GlobalsTarget = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const shim = new Function('process', body)(target.process) as unknown[]
    expect(JSON.parse(JSON.stringify(shim))).toEqual(JSON.parse(node.stdout))
  })
})

// missing-a

// missing-b

// missing-c

// missing-d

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
  const session = async ({ repl, input, output, send, log }: ReplContext): Promise<void> => {
    const server = repl.start({ input, output, terminal: false, prompt: '> ' })
    for (const line of ['var kept = 1', 'let gone = 2', 'kept', 'typeof gone']) await send(line + '\n')
    log(typeof (server as unknown as { context: object }).context)
  }

  it('a var outlives its line in Node and in the page, and a let outlives it in Node only', async () => {
    const node = await replInNode(session)
    const page = await replInShim(session)
    expect(node.out).toContain("> 1\n> 'number'\n")
    expect(page.out).toContain('> 1\n> \'undefined\'\n')
  })

  it('the strict mode of a page keeps no var either', async () => {
    const strict = async ({ repl, input, output, send }: ReplContext): Promise<void> => {
      repl.start({ input, output, terminal: false, prompt: '> ', replMode: repl.REPL_MODE_STRICT })
      for (const line of ['var strictKept = 1', 'typeof strictKept']) await send(line + '\n')
    }
    expect((await replInNode(strict)).out).toContain("'number'")
    expect((await replInShim(strict)).out).toContain("'undefined'")
  })
})

// missing-e
