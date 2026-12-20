// The facts behind the rows of support.json that say something a presence check cannot: where a member works but
// not as Node's does, and what close() does with the port. Each case runs the shim's module and, where Node
// answers differently, Node's own `node:` module beside it, so the row is held to a measured difference.
// support-table.test.ts holds every row to the module's shape; the module's own tests hold the rest.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import { connect, createServer as createRealServer, type Server as RealServer } from 'node:net'
import { format as nodeFormat, inspect as nodeInspect, types as nodeTypes } from 'node:util'
import { fileURLToPath, pathToFileURL as nodePathToFileURL } from 'node:url'
import nodeAssert from 'node:assert'
import nodeOs from 'node:os'
import nodePath from 'node:path'
import { StringDecoder as NodeStringDecoder } from 'node:string_decoder'
import { setTimeout as nodeSleep } from 'node:timers/promises'
import { randomFillSync as nodeRandomFillSync } from 'node:crypto'
import { constants as nodeBufferConstants } from 'node:buffer'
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
    expect([module.isBuiltin('electron'), module.isBuiltin('v8'), module.isBuiltin('node:sqlite'), module.isBuiltin('sqlite')]).toEqual([true, false, true, false])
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
