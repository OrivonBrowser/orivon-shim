// The Worker runtime's three halves, run in-process against a fake parent
// channel: spawn over a real WASI program (JSPI enabled), fork and thread
// over a module the test plays itself.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { hasJspi, jspiWebAssembly } from '../../wasi/tests/support/jspi.js'
import { napiAddon } from '../../addon/tests/support/napi-addons.js'
import { echoProgram, failingProgram, reportWrittenProgram, trappingProgram } from '../../wasi/tests/support/programs.js'
import { instantiateFrom, tourFixture } from '../../wasi-p2/tests/support/component-fixture.js'
import { type OrivonServer, serveOrivon } from '../orivon-server.js'
import type { ParentChannel } from '../parent.js'
import type { FromWorker, ToWorker } from '../protocol.js'
import { NODE_IDENTITY } from '../../node-identity.js'
import { type ForkScope, runFork } from '../runtime-fork.js'
import { runSpawn } from '../runtime-spawn.js'
import { runThread } from '../runtime-thread.js'
import { environmentDataOf } from '../environment-data.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL } from '../symbols.js'
import { THREAD_HUB_SYMBOL, type ThreadHub } from '../thread-hub.js'

// The page's half and the Worker's are one thread here, where a call that blocks until the page answers would wait for
// itself: the Worker has no shared memory, as in an app that is not cross-origin isolated, so it makes none.
vi.mock('../sync-channel.js', async (original) => ({ ...await original<typeof import('../sync-channel.js')>(), hasSharedMemory: () => false }))

let disk: RealDiskFs | undefined
let server: OrivonServer | undefined

afterEach(async () => {
  await server?.dispose()
  await disk?.cleanup()
  disk = undefined
  server = undefined
})

interface FakeParent extends ParentChannel {
  readonly posts: FromWorker[]
  send (message: ToWorker): void
}

/**
 * A parent that acknowledges every chunk of output as it arrives, as an
 * ever-reading page would. Each message is cloned with its transfer list, as
 * postMessage does, so a transferred buffer is detached on the sending side.
 */
function fakeParent (): FakeParent {
  const posts: FromWorker[] = []
  let handler: (message: ToWorker) => void = () => {}
  return {
    posts,
    post: (sent, transfer = []) => {
      const message = structuredClone(sent, { transfer })
      posts.push(message)
      if (message.type === 'output') queueMicrotask(() => { handler({ type: 'ack', stream: message.stream }) })
    },
    onMessage: (next) => { handler = next },
    send: (message) => { handler(message) }
  }
}

function output (parent: FakeParent, stream: 'stdout' | 'stderr'): string {
  return parent.posts.flatMap((post) => post.type === 'output' && post.stream === stream ? [new TextDecoder().decode(post.data)] : []).join('')
}

async function orivonPort (): Promise<MessagePort> {
  disk = await createRealDiskFs()
  const channel = new MessageChannel()
  server = serveOrivon(channel.port1, disk.orivon)
  return channel.port2
}

describe.skipIf(!hasJspi)('runSpawn', () => {
  async function spawnStart (bytes: Uint8Array<ArrayBuffer>): Promise<Parameters<typeof runSpawn>[0]> {
    return { type: 'spawn', program: { kind: 'core', module: new jspiWebAssembly.Module(bytes) }, args: ['prog'], env: {}, preopens: { '/': '/orivon/app' }, orivon: await orivonPort() }
  }

  it('feeds stdin to the program and delivers its stdout, then reports its exit code', async () => {
    const parent = fakeParent()
    const running = runSpawn(await spawnStart(echoProgram()), parent, jspiWebAssembly)
    parent.send({ type: 'stdin', data: new TextEncoder().encode('hello ') })
    parent.send({ type: 'stdin', data: new TextEncoder().encode('world') })
    parent.send({ type: 'stdin-end' })
    await running
    expect(parent.posts.slice(0, 2)).toEqual([{ type: 'stdin-ack', bytes: 0 }, { type: 'started' }])
    expect(parent.posts.reduce((read, post) => post.type === 'stdin-ack' ? read + post.bytes : read, 0)).toBe(11)
    expect(output(parent, 'stdout')).toBe('hello world')
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 0, signal: null })
  })

  it('sends the next chunk of output only once the page has taken the last', async () => {
    const posts: FromWorker[] = []
    let handler: (message: ToWorker) => void = () => {}
    let reading = false
    const parent: ParentChannel = {
      post: (message) => {
        posts.push(message)
        if (reading && message.type === 'output') queueMicrotask(() => { handler({ type: 'ack', stream: message.stream }) })
      },
      onMessage: (next) => { handler = next }
    }
    const running = runSpawn(await spawnStart(echoProgram()), parent, jspiWebAssembly)
    handler({ type: 'stdin', data: new Uint8Array(200).fill(97) })
    handler({ type: 'stdin-end' })
    await vi.waitFor(() => { expect(posts.filter((post) => post.type === 'output')).toHaveLength(1) })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(posts.filter((post) => post.type === 'output')).toHaveLength(1)
    reading = true
    handler({ type: 'ack', stream: 'stdout' })
    await running
    expect(posts.filter((post) => post.type === 'output')).toHaveLength(4)
    expect(posts.at(-1)).toEqual({ type: 'exit', code: 0, signal: null })
  })

  it('tells the program how many bytes fd_write wrote, which a real libc checks before writing again', async () => {
    const parent = fakeParent()
    await runSpawn(await spawnStart(reportWrittenProgram('hello')), parent, jspiWebAssembly)
    expect(output(parent, 'stdout')).toBe('hello')
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 5, signal: null })
  })

  it('makes the tmpdir it was told of in $TMPDIR, as Node\'s always exists', async () => {
    const parent = fakeParent()
    const start = await spawnStart(failingProgram('', 0))
    await runSpawn({ ...start, env: { TMPDIR: '/orivon/app/tmp' } }, parent, jspiWebAssembly)
    expect((await disk?.orivon.fs.stat('tmp'))?.isDirectory).toBe(true)
  })

  it('passes a program\'s own exit code and stderr through', async () => {
    const parent = fakeParent()
    await runSpawn(await spawnStart(failingProgram('bad input\n', 3)), parent, jspiWebAssembly)
    expect(output(parent, 'stderr')).toBe('bad input\n')
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 3, signal: null })
  })

  it('reports a trap as a crash, SIGABRT with no exit code, as Node reports a crashed child', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const parent = fakeParent()
    await runSpawn(await spawnStart(trappingProgram()), parent, jspiWebAssembly)
    expect(output(parent, 'stderr')).toBe('')
    expect(warned).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/ended by SIGABRT after: .*unreachable/))
    warned.mockRestore()
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: null, signal: 'SIGABRT' })
  })

  it('refuses a module that imports anything but WASI, before reporting it started', async () => {
    const parent = fakeParent()
    const foreign = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 9, 1, 3, 101, 110, 118, 1, 102, 0, 0])
    await runSpawn(await spawnStart(foreign), parent, jspiWebAssembly)
    expect(parent.posts).toEqual([{ type: 'failed', error: expect.objectContaining({ code: 'ENOEXEC' }) }])
  })

  it('runs a component\'s jco output: stdin to stdout, a file through the page\'s orivon.fs, stderr, and its exit', async () => {
    const fixture = tourFixture()
    vi.stubGlobal('fetch', async (url: string) => {
      const core = fixture.cores.get(new URL(url).pathname.replace('/bin/tour.p2/', ''))
      return core === undefined ? new Response(null, { status: 404 }) : new Response(core as Uint8Array<ArrayBuffer>)
    })
    const parent = fakeParent()
    const start: Parameters<typeof runSpawn>[0] = {
      type: 'spawn',
      program: { kind: 'component', glue: 'https://app.test/bin/tour.p2/tour.js', base: 'https://app.test/bin/tour.p2/' },
      args: ['tour'],
      env: {},
      preopens: { '/': '/orivon/app' },
      orivon: await orivonPort()
    }
    const running = runSpawn(start, parent, jspiWebAssembly, async () => instantiateFrom(fixture.glue, jspiWebAssembly))
    parent.send({ type: 'stdin', data: new TextEncoder().encode('through a worker\n') })
    parent.send({ type: 'stdin-end' })
    await running
    vi.unstubAllGlobals()
    expect(output(parent, 'stdout')).toBe('through a worker\n')
    expect(output(parent, 'stderr')).toBe('done\n')
    expect(await disk?.readRealFile('from-component.txt')).toBe('written by a component\n')
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 1, signal: null })
  })
})

/** Shared by `runFork` and `runThread` below: `setupChildProcess` is common to both. */
function fakeScope (): ForkScope & { closed: () => boolean, dispatch: (event: Event) => void } {
  const target = new EventTarget()
  let closed = false
  return Object.assign(target, {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    close: () => { closed = true },
    closed: () => closed,
    dispatch: (event: Event) => target.dispatchEvent(event)
  }) as unknown as ForkScope & { closed: () => boolean, dispatch: (event: Event) => void }
}

describe('runFork', () => {
  function forkStart (port: MessagePort, serialization: 'json' | 'advanced' = 'json'): Parameters<typeof runFork>[0] {
    return { type: 'fork', url: 'https://app.test/child.js', argv: ['node', '/child.js', 'a'], env: { MODE: 'test' }, cwd: '/orivon/app', serialization, orivon: port }
  }

  it('gives the module argv, env, the shim globals and orivon, then answers IPC both ways', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { argv: string[], env: Record<string, string>, on: (event: string, listener: (m: unknown) => void) => void, send: (m: unknown) => boolean }
      proc.on('message', (message) => { proc.send({ echo: message, argv: proc.argv, mode: proc.env.MODE }) })
    })
    expect(typeof scope.setImmediate).toBe('function')
    expect(scope.orivon).toBeDefined()
    parent.send({ type: 'ipc', message: { hello: 1 } })
    expect(parent.posts).toContainEqual({ type: 'ipc', message: { echo: { hello: 1 }, argv: ['node', '/child.js', 'a'], mode: 'test' } })
  })

  it('has the IPC members of a Node child process: the public pair over the internal pair, a channel with ref and unref, empty queues', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    type Descriptors = Record<string, PropertyDescriptor | undefined>
    const returned: unknown[] = []
    let seen: { descriptors: Descriptors, lengths: number[], same: boolean, channel: { ref: () => unknown, unref: () => unknown }, queue: unknown, pending: unknown, connected: unknown } | undefined
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as Record<string, unknown> & { send: (...args: unknown[]) => unknown, _send: (...args: unknown[]) => unknown, disconnect: () => unknown, _disconnect: () => unknown, channel: { ref: () => unknown, unref: () => unknown } }
      const names = ['send', 'disconnect', 'connected', '_send', '_disconnect', 'channel', '_handleQueue', '_pendingMessage']
      seen = {
        descriptors: Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(proc, name)])),
        lengths: [proc.send.length, proc._send.length, proc.disconnect.length, proc._disconnect.length],
        same: proc.send === proc._send,
        channel: proc.channel,
        queue: proc._handleQueue,
        pending: proc._pendingMessage,
        connected: proc.connected
      }
      // Node 24.11.1 measured in a fork(): `unref()` and `ref()` return nothing.
      returned.push(proc.channel.unref(), proc.channel.ref())
      proc._send('through the internal pair')
    })
    expect(returned).toEqual([undefined, undefined])
    for (const [name, descriptor] of Object.entries(seen?.descriptors ?? {})) {
      expect(descriptor, name).toMatchObject({ enumerable: true, writable: true, configurable: true })
    }
    // Node's own arities: send and _send take four, disconnect and _disconnect none; the pairs are two functions.
    expect(seen?.lengths).toEqual([4, 4, 0, 0])
    expect(seen?.same).toBe(false)
    expect([seen?.queue, seen?.pending, seen?.connected]).toEqual([null, null, true])
    expect([typeof seen?.channel.ref, typeof seen?.channel.unref]).toEqual(['function', 'function'])
    expect(parent.posts).toContainEqual({ type: 'ipc', message: 'through the internal pair' })
  })

  it('answers a second disconnect() with an \'error\' event of ERR_IPC_DISCONNECTED, and a send() after it with Channel closed, as Node does', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const errors: string[] = []
    const callbacks: unknown[] = []
    let returned: unknown[] = []
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { disconnect: () => unknown, send: (message: unknown, callback?: (error: Error | null) => void) => boolean, on: (event: string, listener: (error: Error & { code?: string }) => void) => void, connected: boolean }
      proc.on('error', (error) => { errors.push(`${String(error.code)}: ${error.message}`) })
      proc.disconnect()
      returned = [proc.connected, proc.disconnect(), proc.send('x'), proc.send('y', (error) => { callbacks.push(error?.message) })]
    })
    await vi.waitFor(() => { expect(callbacks).toEqual(['Channel closed']) })
    // Node 24.11.1: the second disconnect and the send without a callback each emit an error; the send with one calls it.
    expect(errors).toEqual(['ERR_IPC_DISCONNECTED: IPC channel is already disconnected', 'ERR_IPC_CHANNEL_CLOSED: Channel closed'])
    expect(returned).toEqual([false, undefined, false, false])
  })

  it('tells the parent which signals the program listens for, with its IPC channel or without one', async () => {
    for (const leave of [(proc: Record<string, unknown>) => { proc.connected = undefined; proc.send = undefined }, (proc: Record<string, unknown>) => { (proc.disconnect as () => void)() }]) {
      const scope = fakeScope()
      const parent = fakeParent()
      const heard: string[] = []
      await runFork(forkStart(await orivonPort()), parent, scope, async () => {
        const proc = scope.process as unknown as Record<string, unknown> & { on: (event: string, listener: (signal: string) => void) => void }
        leave(proc)
        proc.on('SIGTERM', (signal) => { heard.push(signal) })
      })
      expect(parent.posts).toContainEqual({ type: 'ipc-shim', message: { cmd: 'NODE_ORIVON_SIGNALS', signal: 'SIGTERM', listening: true } })
      parent.send({ type: 'ipc-shim', message: { cmd: 'NODE_ORIVON_SIGNAL', signal: 'SIGTERM' } })
      expect(heard).toEqual(['SIGTERM'])
      await server?.dispose()
      await disk?.cleanup()
    }
  })

  it('ends a child that ran out of work with the exit code its \'exit\' listeners left, as Node does', async () => {
    for (const [left, code] of [[3, 3], [256, 0], [-1, 255]]) {
      const scope = fakeScope()
      const parent = fakeParent()
      await runFork(forkStart(await orivonPort()), parent, scope, async () => {
        const proc = scope.process as unknown as { exitCode: number, on: (event: string, listener: () => void) => void }
        proc.on('exit', () => { proc.exitCode = left as number })
      })
      await vi.waitFor(() => { expect(parent.posts).toContainEqual({ type: 'exit', code, signal: null }) })
      await server?.dispose()
      await disk?.cleanup()
    }
  })

  it('sends console output to the parent as stdout and stderr, and keeps the Worker\'s own console', async () => {
    const scope = fakeScope()
    const own: string[] = []
    const record = (name: string) => (...args: unknown[]) => { own.push(`${name}:${args.join(' ')}`) }
    const console = { log: record('log'), info: record('info'), debug: record('debug'), warn: record('warn'), error: record('error'), trace: record('trace') }
    Object.assign(scope, { console })
    const parent = fakeParent()
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      console.log('listening on %s:%d', '127.0.0.1', 9000)
      console.info({ a: 1 })
      console.warn('careful')
      console.error(new Error('boom').message, 7)
    })
    expect(output(parent, 'stdout')).toBe("listening on 127.0.0.1:9000\n{ a: 1 }\n")
    expect(output(parent, 'stderr')).toBe('careful\nboom 7\n')
    expect(own).toEqual(['log:listening on %s:%d 127.0.0.1 9000', 'info:[object Object]', 'warn:careful', 'error:boom 7'])
  })

  it('routes every console method through process.stdout.write and process.stderr.write, looked up as each call happens', async () => {
    const scope = fakeScope()
    const own: string[] = []
    const console: Record<string, unknown> = { log: (...args: unknown[]) => own.push(`log:${args.join(' ')}`) }
    Object.assign(scope, { console })
    const parent = fakeParent()
    const patched: string[] = []
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const methods = console as Record<string, (...args: unknown[]) => void>
      methods.dir?.({ a: { b: { c: 1 } } }, { depth: 0 })
      methods.table?.([{ a: 1 }])
      methods.assert?.(false, 'nope')
      methods.group?.('outer')
      methods.log?.('inside')
      methods.groupEnd?.()
      methods.count?.('hits')
      const proc = scope.process as unknown as { stdout: { write: (chunk: string) => boolean } }
      const real = proc.stdout.write
      proc.stdout.write = (chunk: string) => { patched.push(chunk); return true }
      methods.log?.('patched')
      proc.stdout.write = real
    })
    expect(patched).toEqual(['patched\n'])
    expect(output(parent, 'stdout')).toBe([
      '{ a: [Object] }',
      '┌─────────┬───┐',
      '│ (index) │ a │',
      '├─────────┼───┤',
      '│ 0       │ 1 │',
      '└─────────┴───┘',
      'outer',
      '  inside',
      'hits: 1',
      ''
    ].join('\n'))
    expect(output(parent, 'stderr')).toBe('Assertion failed: nope\n')
    expect(own).toEqual(['log:inside', 'log:patched'])
  })

  it('installs a global require that esbuild\'s __require finds: a builtin by name, MODULE_NOT_FOUND for any other bare name', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    let seen: { path: unknown, code: unknown } | undefined
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const require = (scope as unknown as { require: (id: string) => unknown }).require
      let code: unknown
      try { require('bufferutil') } catch (error) { code = (error as { code?: string }).code }
      seen = { path: typeof (require('path') as { join: unknown }).join, code }
    })
    expect(seen).toEqual({ path: 'function', code: 'MODULE_NOT_FOUND' })
  })

  it('loads a .node path through the global require as its WebAssembly addon, as module.createRequire does', async () => {
    const addon = napiAddon()
    class FakeRequest {
      status = 0
      response: ArrayBuffer | null = null
      responseType = ''
      #url = ''
      open (_method: string, url: string): void { this.#url = url }
      overrideMimeType (): void {}
      send (): void {
        const found = new URL(this.#url).pathname === '/native/addon.node.wasm'
        this.status = found ? 200 : 404
        this.response = found ? addon.slice().buffer : null
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeRequest)
    vi.stubGlobal('location', { origin: 'https://app.test' })
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const scope = fakeScope()
    const parent = fakeParent()
    let answer: unknown
    let resolved: unknown
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const require = (scope as unknown as { require: ((id: string) => { answer: unknown }) & { resolve: (id: string) => string } }).require
      answer = require('./native/addon.node').answer
      resolved = require.resolve('./native/addon.node')
    })
    write.mockRestore()
    vi.unstubAllGlobals()
    expect(answer).toBe(42)
    expect(resolved).toBe('/orivon/app/native/addon.node')
  })

  it('holds a message sent while the module loads, and delivers it once the module has run', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    let release: () => void = () => {}
    const running = runFork(forkStart(await orivonPort()), parent, scope, async () => {
      await new Promise<void>((resolve) => { release = resolve })
      const proc = scope.process as unknown as { on: (event: string, listener: (m: unknown) => void) => void, send: (m: unknown) => boolean }
      proc.on('message', (message) => { proc.send({ got: message }) })
    })
    parent.send({ type: 'ipc', message: 'early' })
    release()
    await running
    expect(parent.posts).toContainEqual({ type: 'ipc', message: { got: 'early' } })
  })

  it('delivers a signal to a program that is still at a top-level await, as Node does', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const running = runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { once: (event: string, listener: () => void) => void }
      await new Promise<void>((resolve) => { proc.once('SIGTERM', resolve) })
    })
    parent.send({ type: 'ipc-shim', message: { cmd: 'NODE_ORIVON_SIGNAL', signal: 'SIGTERM' } })
    await running
    expect(parent.posts.at(-1)).not.toMatchObject({ type: 'failed' })
  })

  it('delivers a message to a module still loading once it listens, as a top-level await on the first message needs', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const running = runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { once: (event: string, listener: (m: unknown) => void) => void, send: (m: unknown) => boolean }
      const first = await new Promise((resolve) => { proc.once('message', resolve) })
      proc.send({ configuredWith: first })
    })
    parent.send({ type: 'ipc', message: 'config' })
    await running
    expect(parent.posts).toContainEqual({ type: 'ipc', message: { configuredWith: 'config' } })
  })

  it('is Node-shaped like a page (d-0594): a package run there reads process.versions.node', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    let seen: { version: string, versions: Record<string, string>, release: { name: string }, platform: string, arch: string } | undefined
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      seen = scope.process as unknown as typeof seen
    })
    expect(seen?.versions['node']).toBe(NODE_IDENTITY.node)
    expect(seen?.version).toBe(`v${NODE_IDENTITY.node}`)
    expect(seen?.release.name).toBe('node')
    expect(Object.keys(seen?.versions ?? {})).toEqual(Object.keys(NODE_IDENTITY.versions))
    expect(seen?.platform).toBe('linux')
    expect(seen?.arch).toBe('x64')
    expect('browser' in (seen ?? {})).toBe(false)
  })

  it('ends on its own with code 0, after beforeExit, when nothing is pending and nothing listens on the channel, as a Node child does', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const seen: string[] = []
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { on: (event: string, listener: (code: unknown) => void) => void }
      proc.on('beforeExit', () => seen.push('beforeExit'))
      proc.on('exit', () => seen.push('exit'))
    })
    await vi.waitFor(() => { expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 0, signal: null }) })
    expect(seen).toEqual(['beforeExit', 'exit'])
    expect(scope.closed()).toBe(true)
  })

  it('stays alive while a \'message\' listener holds the channel, and ends once the parent disconnects', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const seen: string[] = []
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { on: (event: string, listener: (code: unknown) => void) => void }
      proc.on('message', () => {})
      proc.on('beforeExit', () => seen.push('beforeExit'))
      proc.on('exit', () => seen.push('exit'))
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(parent.posts.some((post) => post.type === 'exit')).toBe(false)
    parent.send({ type: 'disconnect' })
    await vi.waitFor(() => { expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 0, signal: null }) })
    expect(seen).toEqual(['beforeExit', 'exit'])
    expect(scope.closed()).toBe(true)
  })

  it('lets go of the channel when the last \'message\' listener is removed', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { on: (event: string, listener: () => void) => void, off: (event: string, listener: () => void) => void }
      const listener = (): void => {}
      proc.on('message', listener)
      proc.on('disconnect', listener)
      proc.off('message', listener)
      setTimeout(() => { proc.off('disconnect', listener) }, 10)
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(parent.posts.some((post) => post.type === 'exit')).toBe(false)
    await vi.waitFor(() => { expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 0, signal: null }) })
  })

  it('stays alive after disconnecting while a timer is pending, and ends when it fires', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    let fired = false
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { disconnect: () => void }
      scope.setTimeout?.(() => { fired = true }, 40)
      proc.disconnect()
    })
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(parent.posts.some((post) => post.type === 'exit')).toBe(false)
    await vi.waitFor(() => { expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 0, signal: null }) })
    expect(fired).toBe(true)
  })

  it('lets go of the channel at channel.unref() whatever listens, and holds it at channel.ref() whatever listens, as Node does', async () => {
    type Proc = { on: (event: string, listener: () => void) => void, off: (event: string, listener: () => void) => void, channel: { ref: () => void, unref: () => void } }
    // Node 24.11.1, each case run in a fork(): [setup, whether the child ends on its own].
    const cases: Array<[string, (proc: Proc, later: (run: () => void) => void) => void, boolean]> = [
      ['a listener and unref', (proc) => { proc.on('message', () => {}); proc.channel.unref() }, true],
      ['ref with no listener', (proc) => { proc.channel.ref() }, false],
      ['unref, then a listener', (proc, later) => { proc.channel.unref(); later(() => { proc.on('message', () => {}) }) }, true],
      ['a listener, unref, ref, unref', (proc) => { proc.on('message', () => {}); proc.channel.unref(); proc.channel.ref(); proc.channel.unref() }, true],
      ['a listener, unref, then it goes and comes back', (proc, later) => { const listener = (): void => {}; proc.on('message', listener); proc.channel.unref(); later(() => { proc.off('message', listener); proc.on('message', listener) }) }, true],
      ['a listener, ref, then it goes', (proc) => { const listener = (): void => {}; proc.on('message', listener); proc.channel.ref(); proc.off('message', listener) }, false]
    ]
    for (const [name, setup, ends] of cases) {
      const scope = fakeScope()
      const parent = fakeParent()
      await runFork(forkStart(await orivonPort()), parent, scope, async () => {
        setup(scope.process as unknown as Proc, (run) => { scope.setTimeout?.(run, 10) })
      })
      if (ends) {
        await vi.waitFor(() => { expect(parent.posts.at(-1), name).toEqual({ type: 'exit', code: 0, signal: null }) })
      } else {
        await new Promise((resolve) => setTimeout(resolve, 60))
        expect(parent.posts.some((post) => post.type === 'exit'), name).toBe(false)
        parent.send({ type: 'disconnect' })
        await vi.waitFor(() => { expect(parent.posts.at(-1), name).toEqual({ type: 'exit', code: 0, signal: null }) })
      }
    }
  })

  it('serialises messages as JSON by default, dropping what JSON drops', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      (scope.process as unknown as { send: (m: unknown) => boolean }).send({ keep: 1, drop: undefined })
    })
    expect(parent.posts).toContainEqual({ type: 'ipc', message: { keep: 1 } })
  })

  it('reports process.exit as the exit code and ends the Worker, and ignores code after it', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      (scope.process as unknown as { exit: (code: number) => never }).exit(4)
    })
    expect(parent.posts.filter((post) => post.type === 'exit')).toEqual([{ type: 'exit', code: 4, signal: null }])
    expect(scope.closed()).toBe(true)
  })

  it('runs process.exit as Node does: the code is set, \'exit\' is emitted once with _exiting true, and the child ends with the code the listeners left', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const seen: unknown[] = []
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { exit: (code?: number) => never, on: (event: string, listener: (code: number) => void) => void, _exiting: boolean, exitCode: number | undefined }
      proc.on('exit', (code) => { seen.push([code, proc._exiting]); proc.exitCode = 6 })
      proc.exit(4)
    })
    expect(seen).toEqual([[4, true]])
    expect(parent.posts.filter((post) => post.type === 'exit')).toEqual([{ type: 'exit', code: 6, signal: null }])
  })

  it('ends a fork with the exit code Node gives it: the low eight bits, so 256 is 0 and -1 is 255', async () => {
    // Node 24.11.1, fork(): exit(256) ends with 0, exit(-1) with 255, reallyExit(5) with 5.
    for (const [call, expected] of [['exit(256)', 0], ['exit(-1)', 255], ['reallyExit(5)', 5], ['reallyExit(257)', 1]] as const) {
      const scope = fakeScope()
      const parent = fakeParent()
      await runFork(forkStart(await orivonPort()), parent, scope, async () => {
        const proc = scope.process as unknown as Record<string, (code: number) => never>
        const [method, argument] = call.slice(0, -1).split('(') as [string, string]
        proc[method]?.(Number(argument))
      })
      expect(parent.posts.filter((post) => post.type === 'exit'), call).toEqual([{ type: 'exit', code: expected, signal: null }])
    }
  })

  it('ends a fork with no \'exit\' event for reallyExit, and with the signal SIGABRT and no code for abort, as Node does', async () => {
    for (const [method, expected] of [['reallyExit', { type: 'exit', code: 3, signal: null }], ['abort', { type: 'exit', code: null, signal: 'SIGABRT' }]] as const) {
      const scope = fakeScope()
      const parent = fakeParent()
      const seen: string[] = []
      await runFork(forkStart(await orivonPort()), parent, scope, async () => {
        const proc = scope.process as unknown as Record<string, (code?: number) => never> & { on: (event: string, listener: () => void) => void }
        proc.on('exit', () => seen.push('exit'))
        proc[method]?.(3)
      })
      expect(seen, method).toEqual([])
      expect(parent.posts.filter((post) => post.type === 'exit'), method).toEqual([expected])
      expect(scope.closed(), method).toBe(true)
    }
  })

  it('ends a fork that signals its own pid, with the signal and no code and no \'exit\' event, and runs the listeners of a signal it holds', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const seen: unknown[] = []
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { kill: (pid: number, signal?: string) => true, pid: number, on: (event: string, listener: (...args: unknown[]) => void) => void }
      proc.on('exit', () => seen.push('exit'))
      // The listener is called later, so it is waited for, not a time it may take.
      const heard = new Promise<void>((resolve) => { proc.on('SIGUSR2', (...args) => { seen.push(args); resolve() }) })
      proc.kill(proc.pid, 'SIGUSR2')
      seen.push('sent')
      await heard
      proc.kill(proc.pid, 'SIGTERM')
    })
    expect(parent.posts.filter((post) => post.type === 'exit')).toEqual([{ type: 'exit', code: null, signal: 'SIGTERM' }])
    // Node 24.11.1: the listener is called with the name and the number, later, and the signal that ends the child skips 'exit'.
    expect(seen).toEqual(['sent', ['SIGUSR2', 12]])
  })

  it('starts in the directory it was given, keeps its own after chdir, and reads it from cwd()', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const seen: string[] = []
    // A Worker with no synchronous channel cannot ask whether the folder is there, and takes it as given.
    vi.stubGlobal('orivon', {})
    await runFork({ ...forkStart(await orivonPort()), cwd: '/orivon/app/work' }, parent, scope, async () => {
      const proc = scope.process as unknown as { cwd: () => string, chdir: (directory: string) => void }
      seen.push(proc.cwd())
      proc.chdir('inner')
      seen.push(proc.cwd())
      proc.chdir('..')
      seen.push(proc.cwd())
    })
    vi.unstubAllGlobals()
    expect([seen, output(parent, 'stderr')]).toEqual([['/orivon/app/work', '/orivon/app/work/inner', '/orivon/app/work'], ''])
  })

  it('ends with code 1 and the stack on stderr when the module throws, as a Node child does', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    await runFork(forkStart(await orivonPort()), parent, scope, async () => { throw new Error('module failed') })
    expect(output(parent, 'stderr')).toMatch(/module failed/)
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 1, signal: null })
  })

  it('never posts \'crash\' for a fork (only a worker_threads.Worker listens for it), even for an error structured clone alone could not carry', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    // A non-cloneable `cause`: posting this unconditionally, as 'crash' used to be, threw before
    // the stack ever reached stderr and before 'exit' was posted -- a regression for fork.
    const uncloneable = Object.assign(new Error('fork boom'), { cause: { oops () {} } })
    await runFork(forkStart(await orivonPort()), parent, scope, async () => { throw uncloneable })
    expect(parent.posts.some((post) => post.type === 'crash')).toBe(false)
    expect(output(parent, 'stderr')).toMatch(/fork boom/)
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 1, signal: null })
  })

  it('lets an uncaughtException listener keep the child alive, as in Node', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const seen: unknown[] = []
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      (scope.process as unknown as { on: (event: string, listener: (error: unknown) => void) => void }).on('uncaughtException', (error) => { seen.push(error) })
    })
    scope.dispatch(Object.assign(new Event('error', { cancelable: true }), { error: new Error('later') }))
    expect(seen).toHaveLength(1)
    expect(parent.posts.some((post) => post.type === 'exit')).toBe(false)
  })

  it('gives an uncaught error to the capture callback and the monitor, and to no uncaughtException listener, as in Node', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const heard: Array<[string, unknown]> = []
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      const proc = scope.process as unknown as { on: (event: string, listener: (error: unknown) => void) => void, setUncaughtExceptionCaptureCallback: (callback: (error: unknown) => void) => void }
      proc.setUncaughtExceptionCaptureCallback((error) => { heard.push(['capture', error]) })
      proc.on('uncaughtException', (error) => { heard.push(['listener', error]) })
      proc.on('uncaughtExceptionMonitor', (error) => { heard.push(['monitor', error]) })
    })
    const later = new Error('later')
    scope.dispatch(Object.assign(new Event('error', { cancelable: true }), { error: later }))
    expect(heard).toEqual([['monitor', later], ['capture', later]])
    expect(parent.posts.some((post) => post.type === 'exit')).toBe(false)
  })

  it('names an unhandled rejection \'unhandledRejection\' to an uncaughtException listener, as Node does', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const seen: unknown[][] = []
    await runFork(forkStart(await orivonPort()), parent, scope, async () => {
      (scope.process as unknown as { on: (event: string, listener: (...args: unknown[]) => void) => void }).on('uncaughtException', (...args) => { seen.push(args) })
    })
    const reason = new Error('rejected')
    scope.dispatch(Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason }))
    scope.dispatch(Object.assign(new Event('error', { cancelable: true }), { error: reason }))
    expect(seen).toEqual([[reason, 'unhandledRejection'], [reason, 'uncaughtException']])
    expect(parent.posts.some((post) => post.type === 'exit')).toBe(false)
  })
})

describe('runThread', () => {
  function threadStart (port: MessagePort): Parameters<typeof runThread>[0] {
    const { port1 } = new MessageChannel()
    return {
      type: 'thread', url: 'https://app.test/thread.js', argv: ['node', '/thread.js'], env: {}, cwd: '/orivon/app',
      threadId: 1, workerData: undefined, name: 'test thread', parentPort: port1, orivon: port,
      resourceLimits: { maxYoungGenerationSizeMb: 192, maxOldGenerationSizeMb: 4096, codeRangeSizeMb: 0, stackSizeMb: 4 },
      environmentData: new Map(),
      stdin: false, stdout: false, stderr: false
    }
  }

  it('posts \'crash\' for an uncaught error, and never writes to stderr -- Node prints nothing for a thread, only the \'error\' event a worker_threads.Worker relays this as', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    await runThread(threadStart(await orivonPort()), parent, scope, async () => { throw new Error('thread boom') })
    expect(parent.posts).toContainEqual({ type: 'crash', error: expect.objectContaining({ message: 'thread boom' }) })
    expect(output(parent, 'stderr')).toBe('')
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 1, signal: null })
  })

  it('falls back to a plain Error when the thrown value cannot survive structured clone, instead of losing the crash path entirely', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const uncloneable = { message: 'uncloneable', oops () {} }
    await runThread(threadStart(await orivonPort()), parent, scope, async () => { throw uncloneable })
    const crash = parent.posts.find((post): post is Extract<FromWorker, { type: 'crash' }> => post.type === 'crash')
    expect((crash?.error as { message?: unknown } | undefined)?.message).toBe('uncloneable')
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 1, signal: null })
  })

  it('publishes what the thread reads about itself before its module loads: its name, its limits as given, its workerData and the environment data it started with, and refuses what Node refuses in a worker', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const limits = { maxYoungGenerationSizeMb: 7, maxOldGenerationSizeMb: 64, codeRangeSizeMb: 0, stackSizeMb: 4 }
    const seen: Record<string, unknown> = {}
    await runThread({ ...threadStart(await orivonPort()), name: 'abc', resourceLimits: limits, environmentData: new Map([['k', { v: 1 }]]) }, parent, scope, async () => {
      const globals = (scope as unknown as Record<symbol, Record<string, unknown>>)[WORKER_THREADS_SYMBOL] as Record<string, unknown>
      const proc = scope.process as unknown as { chdir: (directory: string) => void }
      Object.assign(seen, {
        name: globals.name, limits: globals.resourceLimits, workerData: globals.workerData, hasWorkerData: 'workerData' in globals,
        data: [...(environmentDataOf(scope))], refused: (() => { try { proc.chdir('/'); return 'no' } catch (error) { return (error as { code: string }).code } })()
      })
    })
    expect(seen).toEqual({ name: 'abc', limits, workerData: undefined, hasWorkerData: true, data: [['k', { v: 1 }]], refused: 'ERR_WORKER_UNSUPPORTED_OPERATION' })
    // What the thread reads is its own copy: changing it leaves the start message's limits alone.
    expect(seen.limits).not.toBe(limits)
  })

  it('runs the string of an eval thread as a script of the scope\'s own global, with module, exports, __filename and __dirname beside require, and loads no module', async () => {
    const scope = fakeScope()
    const evaluated: string[] = []
    Object.assign(scope, { eval: (code: string) => { evaluated.push(code) } })
    const parent = fakeParent()
    await runThread({ ...threadStart(await orivonPort()), url: '', evalSource: 'work()' }, parent, scope, async () => { throw new Error('a module is not loaded for a string') })
    expect(evaluated).toEqual(['work()'])
    expect(scope).toMatchObject({ __filename: '[worker eval]', __dirname: '.', module: { id: '[worker eval]', filename: '/orivon/app/[worker eval]', loaded: false } })
    expect((scope as unknown as { exports: unknown }).exports).toBe((scope as unknown as { module: { exports: unknown } }).module.exports)
    expect(typeof (scope as unknown as { require: unknown }).require).toBe('function')
    await vi.waitFor(() => { expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 0, signal: null }) })
  })

  it('lets the engine\'s EvalError out as the thread\'s error where the policy refuses eval, and never falls back to anything else', async () => {
    const scope = fakeScope()
    const refused = new EvalError("Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script")
    Object.assign(scope, { eval: () => { throw refused } })
    const parent = fakeParent()
    await runThread({ ...threadStart(await orivonPort()), url: '', evalSource: '1 + 1' }, parent, scope, async () => {})
    expect(parent.posts).toContainEqual({ type: 'crash', error: refused })
    expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 1, signal: null })
  })

  it('stops the threads it started, and closes its control port, when it ends', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    const control = new MessageChannel()
    const closed = new Promise((resolve) => { control.port1.addEventListener('close', resolve) })
    control.port1.start()
    const stopped: string[] = []
    await runThread({ ...threadStart(await orivonPort()), control: control.port2, idBlock: { next: 10, end: 20 } }, parent, scope, async () => {
      const hub = (scope as unknown as Record<symbol, ThreadHub>)[THREAD_HUB_SYMBOL] as ThreadHub
      expect(hub.nextId()).toBe(10)
      hub.adopt(() => stopped.push('nested thread'))
    })
    expect(stopped).toEqual([])
    await vi.waitFor(() => { expect(parent.posts.at(-1)).toEqual({ type: 'exit', code: 0, signal: null }) })
    expect(stopped).toEqual(['nested thread'])
    await closed
  })

  it('publishes its liveness where a thread it starts takes a reference, so a ref\'d nested thread keeps it running', async () => {
    const scope = fakeScope()
    const parent = fakeParent()
    await runThread(threadStart(await orivonPort()), parent, scope, async () => {
      const liveness = (scope as unknown as Record<symbol, { ref: () => void, unref: () => void }>)[FORK_LIVENESS_SYMBOL]
      expect(typeof liveness?.ref).toBe('function')
      liveness?.ref()
    })
    expect(parent.posts.some((post) => post.type === 'exit')).toBe(false)
  })
})
