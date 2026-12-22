// A Worker's orivon.* over a MessagePort: the page-side server against a fake
// orivon, the Worker-side client on the other end of a real MessageChannel.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrivonClient } from '../orivon-client.js'
import { type OrivonServer, type RunSpawnSync, serveOrivon } from '../orivon-server.js'
import { CALL_BY, LATE, STORE_CHANGE, STORE_SHARED, createChannelBuffer, decodeReply } from '../sync-channel.js'

interface FakeHandle { id: string, closed: Promise<void>, close: () => Promise<void>, closedCount: () => number }

function fakeHandle (id: string, extra: Record<string, unknown> = {}): FakeHandle & Record<string, unknown> {
  let resolve: () => void = () => {}
  let count = 0
  const closed = new Promise<void>((done) => { resolve = done })
  return { id, closed, close: async () => { count++; resolve() }, closedCount: () => count, ...extra }
}

let server: OrivonServer | undefined
let channel: MessageChannel | undefined

afterEach(async () => {
  await server?.dispose()
  channel?.port2.close()
  server = undefined
})

type Method = (...args: unknown[]) => Promise<unknown>

function connect (orivon: object): { fs: Record<'readFile' | 'stat' | 'missing' | 'toString' | 'open' | 'readFileSync', Method>, net: Record<'connect' | 'listen', Method> } {
  channel = new MessageChannel()
  server = serveOrivon(channel.port1, orivon)
  return createOrivonClient(channel.port2) as never
}

describe('calls that must not be made late', () => {
  type CallBy = <T>(by: number, run: () => T) => T
  const callBy = (client: object): CallBy => (client as Record<symbol, CallBy>)[CALL_BY] as CallBy

  it('are made while their time is not over, and refused by the page once it is', async () => {
    const made: string[] = []
    const client = connect({ fs: { stat: async (path: string) => { made.push(path) } } })
    await callBy(client)(Date.now() + 60_000, async () => await client.fs.stat('in time'))
    await expect(callBy(client)(Date.now() - 1, async () => await client.fs.stat('late'))).rejects.toMatchObject({ code: LATE })
    await client.fs.stat('without a time')
    expect(made).toEqual(['in time', 'without a time'])
  })

  it('keep their time through a Worker that serves another', async () => {
    const made: string[] = []
    const inner = connect({ fs: { stat: async (path: string) => { made.push(path) } } })
    const nested = new MessageChannel()
    // The Worker in the middle takes the call in time, and its page gets to it after.
    const nestedServer = serveOrivon(nested.port1, new Proxy(inner, {
      get: (target, key) => key === CALL_BY ? (by: number, run: () => unknown) => callBy(inner)(by - 120_000, run) : Reflect.get(target, key) as unknown
    }))
    try {
      const grandchild = createOrivonClient(nested.port2) as unknown as { fs: { stat: Method } }
      await expect(callBy(grandchild)(Date.now() + 60_000, async () => await grandchild.fs.stat('late'))).rejects.toMatchObject({ code: LATE })
      expect(made).toEqual([])
    } finally {
      await nestedServer.dispose()
      nested.port2.close()
    }
  })
})

describe('a change to the store of links', () => {
  type Changer = { ask: (order: unknown) => Promise<unknown> }
  const served = globalThis as { [STORE_CHANGE]?: (order: unknown) => Promise<unknown> }

  it('is made by the realm that serves the Worker, and answers undefined where that realm has no fs', async () => {
    const before = served[STORE_CHANGE]
    const client = connect({}) as unknown as Record<symbol, Changer>
    try {
      served[STORE_CHANGE] = async (order) => ({ outcome: order })
      expect(await client[STORE_CHANGE]?.ask(['unlinking', 'a'])).toEqual({ outcome: ['unlinking', 'a'] })
      delete served[STORE_CHANGE]
      expect(await client[STORE_CHANGE]?.ask(['unlinking', 'a'])).toBeUndefined()
    } finally {
      if (before !== undefined) served[STORE_CHANGE] = before
    }
  })

  it('that gives the site\'s files several names is told with the next answer, one that is an error too', async () => {
    const page = globalThis as { [STORE_SHARED]?: () => boolean }
    const before = page[STORE_SHARED]
    try {
      for (const member of ['stat', 'missing'] as const) {
        const client = connect({ fs: { stat: async () => 1 } })
        const shared = (): unknown => (client as unknown as Record<symbol, unknown>)[STORE_SHARED]
        page[STORE_SHARED] = () => false
        await client.fs.stat('a')
        expect(shared()).toBe(false)
        const made = client.fs[member]('a').catch(() => {})
        // The Worker, a realm of its own, has called: what is said from here on is the page's.
        page[STORE_SHARED] = () => true
        await made
        expect(shared()).toBe(true)
        await server?.dispose()
      }
    } finally {
      if (before === undefined) delete page[STORE_SHARED]
      else page[STORE_SHARED] = before
    }
  })

  it.each(['a Worker made by itself, where the page has no fs,', 'another tab made'])('that %s is told to the Workers with their next answer', async (whose) => {
    const realm = globalThis as { [STORE_SHARED]?: (told?: true) => boolean }
    const before = realm[STORE_SHARED]
    vi.resetModules()
    const fresh = await import('../orivon-server.js')
    const servers: OrivonServer[] = []
    const worker = (): { fs: Record<'stat', Method>, [STORE_SHARED]: unknown } => {
      const { port1, port2 } = new MessageChannel()
      servers.push(fresh.serveOrivon(port1, { fs: { stat: async () => 1 } }))
      return createOrivonClient(port2) as never
    }
    const [first, second] = [worker(), worker()]
    const tab = new BroadcastChannel('orivon.fs.watch')
    try {
      delete realm[STORE_SHARED]
      await second.fs.stat('a')
      expect(second[STORE_SHARED]).toBe(false)
      if (whose === 'another tab made') {
        tab.postMessage({ t: 'store', change: { kind: 'links', gen: 'g', seq: 1, hard: true, at: 0, names: ['a'] } })
      } else {
        // The first is a realm of its own: only its call finds this.
        realm[STORE_SHARED] = () => true
        const made = first.fs.stat('a')
        delete realm[STORE_SHARED]
        await made
      }
      await expect.poll(async () => { await second.fs.stat('a'); return second[STORE_SHARED] }).toBe(true)
    } finally {
      tab.close()
      if (before !== undefined) realm[STORE_SHARED] = before
      for (const one of servers) await one.dispose()
    }
  })
})

describe('calls', () => {
  it('makes a namespace call on the page and returns its value', async () => {
    const client = connect({ fs: { readFile: async (path: string) => new TextEncoder().encode(`contents of ${path}`) } })
    expect(new TextDecoder().decode(await client.fs.readFile('a.txt') as Uint8Array)).toBe('contents of a.txt')
  })

  it('rethrows the page\'s error with its code and platformCode, so the shim maps it as it would on the page', async () => {
    const client = connect({ fs: { stat: async () => { throw Object.assign(new Error('nope'), { name: 'OrivonError', code: 'internal', platformCode: 'EISDIR' }) } } })
    await expect(client.fs.stat('x')).rejects.toMatchObject({ name: 'OrivonError', code: 'internal', platformCode: 'EISDIR', message: 'nope' })
  })

  it('names a method the page\'s orivon does not have, and never reaches an inherited one', async () => {
    const client = connect({ fs: {} })
    await expect(client.fs.missing()).rejects.toThrow(/orivon has no method fs.missing/)
    await expect(client.fs.toString()).rejects.toThrow(/orivon has no method fs.toString/)
  })

  it('serves its own orivon to a child of its own, so a call from that child reaches the page', async () => {
    // A Worker that spawns a program serves the Worker's client as that program's orivon.
    const inner = connect({ fs: { mkdir: async (path: string) => `made ${path}` } })
    const nested = new MessageChannel()
    const nestedServer = serveOrivon(nested.port1, inner)
    try {
      const grandchild = createOrivonClient(nested.port2) as unknown as { fs: { mkdir: Method, toString: Method } }
      expect(await grandchild.fs.mkdir('/data')).toBe('made /data')
      // The page's own-property check still decides: an inherited member is refused there.
      await expect(grandchild.fs.toString()).rejects.toThrow(/orivon has no method fs.toString/)
    } finally {
      await nestedServer.dispose()
      nested.port2.close()
    }
  })

  it('refuses readFileSync by name without shared memory, and is never mistaken for a promise', async () => {
    // A Worker of an app that is not cross-origin isolated has no SharedArrayBuffer to block on.
    vi.stubGlobal('SharedArrayBuffer', undefined)
    const client = connect({ fs: {} })
    vi.unstubAllGlobals()
    expect(() => (client.fs.readFileSync as unknown as () => void)()).toThrow(/not available in a Worker of an app that is not cross-origin isolated/)
    expect((client as { then?: unknown }).then).toBeUndefined()
    expect(await Promise.resolve(client.fs)).toBeDefined()
  })
})

describe('handles', () => {
  it('calls a returned handle\'s methods by number, and resolves its closed when the page\'s does', async () => {
    const file = fakeHandle('f1', { read: async ({ length }: { length: number }) => new Uint8Array(length).fill(7) })
    const client = connect({ fs: { open: async () => file } })
    const handle = await client.fs.open('a', 'r') as { id: string, closed: Promise<void>, read: Method, close: Method }
    expect(handle.id).toBe('f1')
    expect(await handle.read({ position: 0, length: 3 })).toEqual(new Uint8Array([7, 7, 7]))
    await handle.close()
    await expect(handle.closed).resolves.toBeUndefined()
    await expect(handle.read({ position: 0, length: 1 })).rejects.toMatchObject({ code: 'closed' })
  })

  it('transfers a socket\'s byte streams to the Worker whole, and copies its plain fields', async () => {
    const readable = new ReadableStream<Uint8Array>({ start: (controller) => { controller.enqueue(new Uint8Array([1, 2])); controller.close() } })
    const written: Uint8Array[] = []
    const writable = new WritableStream<Uint8Array>({ write: (chunk) => { written.push(chunk) } })
    const socket = fakeHandle('s1', { readable, writable, remoteAddress: '1.2.3.4', remotePort: 443 })
    const client = connect({ net: { connect: async () => socket } })
    const remote = await client.net.connect({ host: 'x', port: 443 }) as { readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array>, remotePort: number }
    expect(remote.remotePort).toBe(443)
    expect((await remote.readable.getReader().read()).value).toEqual(new Uint8Array([1, 2]))
    const writer = remote.writable.getWriter()
    await writer.write(new Uint8Array([9]))
    await writer.close()
    await vi.waitFor(() => { expect(written).toEqual([new Uint8Array([9])]) })
  })

  it('pumps a server\'s connections one handle at a time, since a stream of handles cannot be transferred', async () => {
    const accepted = fakeHandle('c1', { remotePort: 5555 })
    const connections = new ReadableStream({ start: (controller) => { controller.enqueue(accepted); controller.close() } })
    const client = connect({ net: { listen: async () => fakeHandle('l1', { connections, localPort: 8080 }) } })
    const listener = await client.net.listen({ port: 8080 }) as { connections: ReadableStream<{ id: string, remotePort: number }>, localPort: number }
    const reader = listener.connections.getReader()
    const first = await reader.read()
    expect(first.value).toMatchObject({ id: 'c1', remotePort: 5555 })
    expect((await reader.read()).done).toBe(true)
  })

  it('keeps a handle\'s platformCode when its closed rejects, as a socket reset carries it', async () => {
    let fail: (error: unknown) => void = () => {}
    const socket = { id: 's2', closed: new Promise<void>((_resolve, reject) => { fail = reject }), close: async () => {} }
    const client = connect({ net: { connect: async () => socket } })
    const remote = await client.net.connect({}) as { closed: Promise<void> }
    fail(Object.assign(new Error('reset'), { name: 'OrivonError', code: 'reset', platformCode: 'ECONNRESET' }))
    await expect(remote.closed).rejects.toMatchObject({ code: 'reset', platformCode: 'ECONNRESET' })
  })

  it('closes a handle whose call finishes after the Worker is gone, which nobody is left to close', async () => {
    const socket = fakeHandle('late')
    let answer: (() => void) | undefined
    const client = connect({ net: { connect: async () => await new Promise((resolve) => { answer = () => { resolve(socket) } }) } })
    void client.net.connect({ host: 'x', port: 443 }).catch(() => {})
    await vi.waitFor(() => { expect(answer).toBeDefined() })

    await server?.dispose()
    server = undefined
    answer?.()

    await vi.waitFor(() => { expect(socket.closedCount()).toBe(1) })
  })

  it('closes every handle the Worker still holds when it is disposed', async () => {
    const file = fakeHandle('f2')
    const client = connect({ fs: { open: async () => file } })
    await client.fs.open('a', 'r')
    await server?.dispose()
    server = undefined
    expect(file.closedCount()).toBe(1)
  })
})

/**
 * One synchronous call answered by the server, read without blocking: this
 * thread serves it too. The header is sync-channel.ts's: a state word
 * (1 once written), the chunk's length, and the data after 16 bytes.
 */
async function syncReply (orivon: object, path: string[]): Promise<unknown> {
  channel = new MessageChannel()
  server = serveOrivon(channel.port1, orivon)
  const buffer = createChannelBuffer()
  const header = new Int32Array(buffer, 0, 4)
  channel.port2.postMessage({ syncBuffer: buffer })
  channel.port2.postMessage({ path, args: [], id: 1, sync: true })
  await vi.waitFor(() => { expect(Atomics.load(header, 0)).toBe(1) })
  return decodeReply(new Uint8Array(buffer, 16, header[1]).slice())
}

describe('synchronous calls', () => {
  it('refuse a value holding a stream, and cancel it rather than leave it open on the page', async () => {
    const cancel = vi.fn(async () => {})
    const stream = new ReadableStream({ cancel })
    expect(await syncReply({ net: { stream: async () => stream } }, ['net', 'stream'])).toMatchObject({ ok: false, error: { name: 'OrivonShimError' } })
    expect(cancel).toHaveBeenCalled()
  })

  it('refuse a handle whose streams are pumped, and close it', async () => {
    const server = fakeHandle('listener', { connections: new ReadableStream() })
    expect(await syncReply({ net: { listen: async () => server } }, ['net', 'listen'])).toMatchObject({ ok: false })
    expect(server.closedCount()).toBe(1)
  })

  it('answer a value that cannot be encoded with an error, never silence the Worker is waiting on', async () => {
    expect(await syncReply({ app: { big: async () => 1n } }, ['app', 'big'])).toMatchObject({ ok: false, error: { name: 'TypeError' } })
  })

  it('ignore a reply channel the page cannot write into', () => {
    channel = new MessageChannel()
    server = serveOrivon(channel.port1, {})
    expect(() => { (channel?.port1.onmessage as (event: { data: unknown }) => void)({ data: { syncBuffer: new SharedArrayBuffer(16) } }) }).not.toThrow()
    expect(() => { (channel?.port1.onmessage as (event: { data: unknown }) => void)({ data: { syncBuffer: new ArrayBuffer(64) } }) }).not.toThrow()
  })
})

/** spawnSync's own request kind (CallBody's spawnSync variant): answered by the runSpawnSync serveOrivon is given, never by an orivon.* path. */
async function syncSpawnReply (runSpawnSync: RunSpawnSync, payload: unknown): Promise<unknown> {
  channel = new MessageChannel()
  server = serveOrivon(channel.port1, {}, runSpawnSync)
  const buffer = createChannelBuffer()
  const header = new Int32Array(buffer, 0, 4)
  channel.port2.postMessage({ syncBuffer: buffer })
  channel.port2.postMessage({ spawnSync: payload, id: 1, sync: true })
  await vi.waitFor(() => { expect(Atomics.load(header, 0)).toBe(1) })
  return decodeReply(new Uint8Array(buffer, 16, header[1]).slice())
}

describe('child_process\'s spawnSync request kind', () => {
  it('is answered by the runSpawnSync serveOrivon was given, with its payload untouched', async () => {
    const seen: unknown[] = []
    const runSpawnSync = async (payload: unknown): Promise<unknown> => { seen.push(payload); return { pid: 1, status: 0, signal: null } }
    expect(await syncSpawnReply(runSpawnSync, { command: '/bin/echo' })).toMatchObject({ ok: true, value: { pid: 1, status: 0, signal: null } })
    expect(seen).toEqual([{ command: '/bin/echo' }])
  })

  it('is a named error, never silence, when no runSpawnSync was given to serve it', async () => {
    channel = new MessageChannel()
    server = serveOrivon(channel.port1, {})
    const buffer = createChannelBuffer()
    const header = new Int32Array(buffer, 0, 4)
    channel.port2.postMessage({ syncBuffer: buffer })
    channel.port2.postMessage({ spawnSync: {}, id: 1, sync: true })
    await vi.waitFor(() => { expect(Atomics.load(header, 0)).toBe(1) })
    expect(decodeReply(new Uint8Array(buffer, 16, header[1]).slice())).toMatchObject({ ok: false, error: { message: expect.stringContaining('child_process.spawnSync') } })
  })

  // The client's own SPAWN_SYNC-exposed function genuinely blocks (callSync,
  // orivon-client.ts) -- calling it here, on the same thread that would have
  // to answer it, would deadlock (this file's own syncReply/syncSpawnReply
  // helpers exist to avoid exactly that). worker/tests/sync-channel.test.ts
  // proves the client's blocking route end to end, in a real thread;
  // child-process/tests/child-process.test.ts's runSpawnSync suite proves
  // what the server side does with a spawnSync payload against real WASI
  // programs.

  // Finding 20: a Worker killed (or its page tab closed) while blocked in
  // spawnSync used to leave its own grandchild running forever on this
  // side -- nothing here ever asked it to stop. `registerChild` is how
  // runSpawnSync now hands this server a way to.
  it('dispose() kills a spawnSync grandchild still running when the Worker that asked for it goes away', async () => {
    let killed = false
    let started: (() => void) | undefined
    const stillRunning = new Promise<void>((resolve) => { started = resolve })
    const runSpawnSync: RunSpawnSync = async (_payload, registerChild) => {
      registerChild((/* kill */) => { killed = true })
      started?.()
      return await new Promise(() => {}) // never resolves on its own -- only dispose() ends this test's own wait
    }
    channel = new MessageChannel()
    server = serveOrivon(channel.port1, {}, runSpawnSync)
    channel.port2.postMessage({ spawnSync: { command: '/bin/x' }, id: 1 })
    await stillRunning
    expect(killed).toBe(false)
    await server.dispose()
    expect(killed).toBe(true)
  })

  it('does not try to kill a spawnSync grandchild that already finished', async () => {
    let killCalls = 0
    const runSpawnSync: RunSpawnSync = async (_payload, registerChild) => {
      registerChild(() => { killCalls++ })
      return { pid: 1, status: 0, signal: null }
    }
    expect(await syncSpawnReply(runSpawnSync, { command: '/bin/x' })).toMatchObject({ ok: true })
    await server?.dispose()
    expect(killCalls).toBe(0)
  })
})

describe('a net.connect the Worker abandons (ADR-0071)', () => {
  it('reaches the page as a signal that aborts when the Worker aborts, and the signal never crosses the port', async () => {
    const seen: Array<{ opts: Record<string, unknown>, signal: AbortSignal | undefined }> = []
    const client = connect({
      net: {
        connect: async (opts: { signal?: AbortSignal }) => await new Promise((_resolve, reject) => {
          seen.push({ opts, signal: opts.signal })
          opts.signal?.addEventListener('abort', () => { reject(Object.assign(new Error('abandoned'), { name: 'OrivonError', code: 'closed' })) }, { once: true })
        })
      }
    })
    const controller = new AbortController()
    const dial = client.net.connect({ host: 'x', port: 443, signal: controller.signal })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect(seen[0]?.signal?.aborted).toBe(false)

    controller.abort()

    await expect(dial).rejects.toMatchObject({ code: 'closed' })
    expect(seen[0]?.signal?.aborted).toBe(true)
    expect(seen[0]?.opts).toMatchObject({ host: 'x', port: 443 })
  })

  it('rejects closed for a signal that is already aborted', async () => {
    const client = connect({
      net: { connect: async (opts: { signal?: AbortSignal }) => await new Promise((_resolve, reject) => { opts.signal?.addEventListener('abort', () => { reject(Object.assign(new Error('abandoned'), { name: 'OrivonError', code: 'closed' })) }, { once: true }) }) }
    })

    await expect(client.net.connect({ host: 'x', port: 443, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'closed' })
  })

  it('leaves a call without a signal as it was', async () => {
    const seen: unknown[] = []
    const client = connect({ net: { connect: async (opts: unknown) => { seen.push(opts); return fakeHandle('s9') } } })

    await client.net.connect({ host: 'x', port: 443 })

    expect(seen).toEqual([{ host: 'x', port: 443 }])
  })

  it('injects a signal into net.connect and net.connectSecure alone, whatever a message claims', async () => {
    const seen: unknown[] = []
    channel = new MessageChannel()
    server = serveOrivon(channel.port1, { fs: { readFile: async (opts: unknown) => { seen.push(opts); return new Uint8Array() } } })
    channel.port2.postMessage({ path: ['fs', 'readFile'], args: [{ a: 1 }], id: 1, abandonable: true })

    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect(seen[0]).toEqual({ a: 1 })
  })
})
