import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ForkStart, FromWorker, ToWorker } from '../protocol.js'
import { mayMake } from '../makes-workers.js'
import { PipeReader } from '../stdin-pipe.js'
import type { StartChildMessage } from '../host-protocol.js'

interface Posted { readonly message: unknown, readonly transfer: readonly Transferable[] | undefined }

class FakeWorker extends EventTarget {
  onmessage: ((event: { data: FromWorker }) => void) | null = null
  onerror: ((event: { preventDefault: () => void, message: string }) => void) | null = null
  readonly posted: Posted[] = []
  terminated = false

  postMessage (message: unknown, transfer?: readonly Transferable[]): void {
    this.posted.push({ message, transfer })
  }

  terminate (): void { this.terminated = true }
  emit (data: FromWorker): void { this.onmessage?.({ data }); this.dispatchEvent(new MessageEvent('message', { data })) }
}

const createdWorkers: FakeWorker[] = []
const failNextWorker = { value: false }

vi.mock('../launch.js', () => ({
  loadChildRuntime: () => undefined,
  createChildWorker: (_name: string) => {
    if (failNextWorker.value) { failNextWorker.value = false; throw new Error('CSP refused a Worker') }
    const worker = new FakeWorker()
    createdWorkers.push(worker)
    return worker
  }
}))

const disposedServers: Array<() => void> = []
vi.mock('../orivon-server.js', () => ({
  serveOrivon: vi.fn(() => ({ dispose: vi.fn(async () => { disposedServers.push(() => {}) }) }))
}))

/** A spawn's program-loading result for the next call, set per test: a program to resolve with,
 * or an error to reject with (../child-process/program.js's own SpawnError shape). `gate`, when
 * set, is awaited first -- a test's way of holding `loadProgram` pending, to drive a message or a
 * close through the page's per-child port before the real Worker exists. */
const nextProgram: { value?: unknown, error?: Error | undefined, gate?: Promise<void> | undefined } = {}
const loadProgram = vi.fn(async (_command: string, _args: readonly string[]) => {
  if (nextProgram.gate !== undefined) await nextProgram.gate
  if (nextProgram.error !== undefined) throw nextProgram.error
  return nextProgram.value
})
vi.mock('../../child-process/program.js', () => ({ loadProgram }))

const { createChildHost } = await import('../host.js')

const HOST_ORIGIN = 'https://app.example'

beforeEach(() => {
  createdWorkers.length = 0
  disposedServers.length = 0
  nextProgram.value = undefined
  nextProgram.error = undefined
  nextProgram.gate = undefined
  loadProgram.mockClear()
  vi.stubGlobal('location', { origin: HOST_ORIGIN })
})

/** A page port pair: `page` is what the test drives (as `../child-process/host-client.ts` would), `hostSide` is what `addPage` receives. */
function pagePortPair (): { page: MessagePort, hostSide: MessagePort } {
  const { port1, port2 } = new MessageChannel()
  port1.start()
  return { page: port1, hostSide: port2 }
}

function startChildMessage (start: StartChildMessage['start'], extra: readonly Transferable[] = []): { message: StartChildMessage, childPage: MessagePort } {
  const { port1, port2 } = new MessageChannel()
  port1.start()
  return { message: { type: 'start-child', port: port2, start, extra }, childPage: port1 }
}

function waitFor (predicate: () => boolean, description: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const check = (): void => {
      if (predicate()) { resolve(); return }
      if (Date.now() - start > 2000) { reject(new Error(`timed out waiting for: ${description}`)); return }
      setTimeout(check, 5)
    }
    check()
  })
}

/** The pipe the host gave the child's Worker to read. */
function inputOf (worker: FakeWorker): PipeReader {
  return new PipeReader((worker.posted[0]?.message as ForkStart).stdinPipe as SharedArrayBuffer)
}

const inputEnded = (worker: FakeWorker): boolean => worker.posted.length > 0 && inputOf(worker).readNow(1)?.length === 0

describe('createChildHost', () => {
  it('gives a fork a maker port for its threads where the host is cross-origin isolated', async () => {
    vi.stubGlobal('crossOriginIsolated', true)
    const { page, hostSide } = pagePortPair()
    createChildHost({} as never).addPage(hostSide)
    const { message } = startChildMessage({ type: 'fork', url: `${HOST_ORIGIN}/app.js`, argv: [], env: {}, cwd: '/', serialization: 'json' })
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers[0]?.posted.length === 1, 'the start message')
    const start = createdWorkers[0]!.posted[0]!
    const maker = (start.message as { threadMaker?: MessagePort }).threadMaker
    expect(maker instanceof MessagePort).toBe(true)
    expect(start.transfer?.includes(maker!)).toBe(true)
    vi.unstubAllGlobals()
  })

  /** The Worker of a spawn that is `program` once it is loaded. */
  async function spawned (program: unknown): Promise<{ worker: FakeWorker, childPage: MessagePort }> {
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)
    nextProgram.value = program
    const { message, childPage } = startChildMessage({ type: 'spawn', command: '/bin/x.wasm', args: ['x'], env: {}, preopens: {} } as never)
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers[0]?.posted.length === 1, 'the start message')
    return { worker: createdWorkers[0] as FakeWorker, childPage }
  }

  it('ends a child\'s Worker once the child is over, but not while it has children running', async () => {
    const { worker } = await spawned({ kind: 'command' })
    worker.emit({ type: 'exit', code: 0, signal: null, orphans: true })
    expect(worker.terminated).toBe(false)
    worker.emit({ type: 'gone' })
    expect(worker.terminated).toBe(true)
  })

  it('ends a child\'s Worker whose start failed, though the page may be gone', async () => {
    const { worker, childPage } = await spawned({ kind: 'command' })
    childPage.close()
    worker.emit({ type: 'failed', error: { name: 'Error', message: 'no' } })
    expect(worker.terminated).toBe(true)
  })

  it('leaves the end of a WASIX program\'s Worker to it, and has it leave where the page ends it or it fails', async () => {
    const { worker, childPage } = await spawned({ kind: 'threaded' })
    childPage.postMessage({ type: 'terminate' })
    await waitFor(() => worker.posted.length === 2, 'the word to leave')
    expect([worker.posted[1]?.message, worker.terminated]).toEqual([{ type: 'leave' }, false])
    createdWorkers.length = 0
    const { worker: other } = await spawned({ kind: 'threaded' })
    other.onerror?.({ preventDefault: () => {}, message: 'thrown' })
    expect([other.posted[1]?.message, other.terminated]).toEqual([{ type: 'leave' }, false])
    createdWorkers.length = 0
    const { worker: ended } = await spawned({ kind: 'threaded' })
    ended.emit({ type: 'exit', code: 0, signal: null })
    expect(ended.terminated).toBe(false)
  })

  it('has a forked child that made Workers of its own leave before it is ended, and ends any other at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { page, hostSide } = pagePortPair()
      createChildHost({} as never).addPage(hostSide)
      const start = async (): Promise<{ worker: FakeWorker, childPage: MessagePort }> => {
        const at = createdWorkers.length
        const { message, childPage } = startChildMessage({ type: 'fork', url: `${HOST_ORIGIN}/app.js`, argv: [], env: {}, cwd: '/', serialization: 'json' })
        page.postMessage(message, [message.port])
        await vi.waitUntil(() => createdWorkers[at]?.posted.length === 1)
        return { worker: createdWorkers[at]!, childPage }
      }
      const [plain, nested] = [await start(), await start()]
      expect(mayMake((nested.worker.posted[0]!.message as ForkStart).workers)).toBe(true)
      nested.worker.emit({ type: 'started' })
      for (const { childPage } of [plain, nested]) childPage.postMessage({ type: 'terminate' })
      await vi.waitUntil(() => plain.worker.terminated && nested.worker.posted.length === 2)
      expect(nested.worker.posted[1]!.message).toEqual({ type: 'leave' })
      expect(nested.worker.terminated).toBe(false)
      // Its files and sockets are not its own any more, whatever it is still doing.
      expect(disposedServers.length).toBe(2)
      vi.advanceTimersByTime(2000)
      expect(nested.worker.terminated).toBe(true)
      // The other is being ended, and makes none any more.
      expect(mayMake((plain.worker.posted[0]!.message as ForkStart).workers)).toBe(false)
    } finally { vi.useRealTimers() }
  })

  it('starts a fork, relays its FromWorker messages back to the page', async () => {
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({
      type: 'fork', url: `${HOST_ORIGIN}/app.js`, argv: ['node', '/app.js'], env: {}, cwd: '/', serialization: 'json'
    })
    page.postMessage(message, [message.port])

    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created')
    const worker = createdWorkers[0] as FakeWorker
    worker.emit({ type: 'started' })

    const received: FromWorker[] = []
    childPage.onmessage = (event) => { received.push(event.data as FromWorker) }
    await waitFor(() => received.length === 1, 'the started message to reach the page')
    expect(received[0]).toEqual({ type: 'started' })
  })

  it('forwards stdin and IPC from the page straight to the real Worker', async () => {
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({
      type: 'fork', url: `${HOST_ORIGIN}/app.js`, argv: [], env: {}, cwd: '/', serialization: 'json'
    })
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created')
    const worker = createdWorkers[0] as FakeWorker

    childPage.postMessage({ type: 'ipc', message: { hello: 1 } } satisfies ToWorker)
    await waitFor(() => worker.posted.some((p) => (p.message as ToWorker).type === 'ipc'), 'the ipc message to reach the Worker')
    expect(worker.posted.at(-1)?.message).toEqual({ type: 'ipc', message: { hello: 1 } })

    // stdin goes into the shared pipe, which a blocked Worker can read, never as a message.
    const input = inputOf(worker)
    childPage.postMessage({ type: 'stdin', data: new Uint8Array([4, 5]) } satisfies ToWorker)
    childPage.postMessage({ type: 'stdin-end' } satisfies ToWorker)
    expect([...await input.read(10)]).toEqual([4, 5])
    expect([...await input.read(10)]).toEqual([])
    expect(worker.posted.some((p) => (p.message as ToWorker).type.startsWith('stdin'))).toBe(false)
  })

  it('loads a spawned program itself, then starts a Worker with it', async () => {
    const program = { kind: 'component', glue: `${HOST_ORIGIN}/prog.p2/prog.js`, base: `${HOST_ORIGIN}/prog.p2/` }
    nextProgram.value = program
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({
      type: 'spawn', command: '/prog', args: ['/prog', 'a'], env: { FOO: 'bar' }, preopens: { '/': '/' }
    })
    page.postMessage(message, [message.port])

    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created')
    // `start.args` carries argv0 (`child.spawnargs`, matching the worker's
    // own argv below) -- `loadProgram` wants the plain args, never argv0
    // (shim finding 14: the host used to pass the whole thing through,
    // handing a spawned program one extra leading argument the local path
    // never did).
    expect(loadProgram).toHaveBeenCalledWith('/prog', ['a'])
    const worker = createdWorkers[0] as FakeWorker
    expect(worker.posted[0]?.message).toMatchObject({
      type: 'spawn', program, args: ['/prog', 'a'], env: { FOO: 'bar' }, preopens: { '/': '/' }
    })

    worker.emit({ type: 'started' })
    const received: FromWorker[] = []
    childPage.onmessage = (event) => { received.push(event.data as FromWorker) }
    await waitFor(() => received.length === 1, 'the started message to reach the page')
    expect(received[0]).toEqual({ type: 'started' })
  })

  it('hands a WASIX program what the site was granted of this computer, which the page does not send', async () => {
    const { page, hostSide } = pagePortPair()
    nextProgram.value = { kind: 'threaded', path: '/bin/tool.wasm', bytes: new Uint8Array() }
    const app = {
      undeclaredResources: { openFiles: 100_000, programs: 64, threads: 512, sharedMemoryBytes: 1 << 28 },
      grants: async () => [{ capability: 'resources', patterns: ['programs:200'] }]
    }
    createChildHost({ app } as never).addPage(hostSide)
    const { message } = startChildMessage({ type: 'spawn', command: '/bin/tool.wasm', args: ['/bin/tool.wasm'], env: {}, preopens: {} })
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers[0]?.posted.length === 1, 'the start message')
    expect(createdWorkers[0]!.posted[0]!.message).toMatchObject({ resources: { programs: 200, threads: 512, sharedMemoryBytes: 1 << 28, declarable: true } })
  })

  it('hands the Worker everything the page asked of a program, whatever a later field is called', async () => {
    nextProgram.value = { kind: 'threaded' }
    const { page, hostSide } = pagePortPair()
    createChildHost({} as never).addPage(hostSide)
    const asked = {
      args: ['tool', 'x'], env: { A: '1' }, preopens: { '.': '/orivon/app' }, pid: 7, ppid: 3, programs: '/tools/',
      terminal: { columns: 80, rows: 24 }, pipes: [3], ipc: 4, detached: true as const
    }
    const { message } = startChildMessage({ type: 'spawn', command: '/tool.wasm', ...asked })
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers[0]?.posted.length === 1, 'the start message')
    expect(createdWorkers[0]!.posted[0]!.message).toMatchObject({ type: 'spawn', program: { kind: 'threaded' }, ...asked })
    expect(createdWorkers[0]!.posted[0]!.message).not.toHaveProperty('command')
  })

  it('buffers a message sent while a spawn\'s own program is still loading, and delivers it once the Worker exists', async () => {
    let release: () => void = () => {}
    nextProgram.gate = new Promise((resolve) => { release = resolve })
    nextProgram.value = { kind: 'component', glue: `${HOST_ORIGIN}/prog.p2/prog.js`, base: `${HOST_ORIGIN}/prog.p2/` }

    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({ type: 'spawn', command: '/prog', args: [], env: {}, preopens: {} })
    page.postMessage(message, [message.port])

    // Sent while loadProgram is still gated -- before this file's own
    // `port.onmessage` has ever been assigned to anything but a buffer.
    childPage.postMessage({ type: 'stdin-end' } satisfies ToWorker)
    expect(createdWorkers).toHaveLength(0) // still loading; nothing to have lost the message to yet

    release()
    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created once loading finishes')
    const worker = createdWorkers[0] as FakeWorker
    await waitFor(() => inputEnded(worker), 'the buffered stdin-end to reach the Worker, not be lost')
  })

  it('a page port closed while a spawn\'s own program is still loading orphans the child once it starts, rather than losing the close', async () => {
    let release: () => void = () => {}
    nextProgram.gate = new Promise((resolve) => { release = resolve })
    nextProgram.value = { kind: 'component', glue: `${HOST_ORIGIN}/prog.p2/prog.js`, base: `${HOST_ORIGIN}/prog.p2/` }

    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({ type: 'spawn', command: '/prog', args: [], env: {}, preopens: {} })
    page.postMessage(message, [message.port])

    childPage.close() // the page goes away before the Worker even exists
    expect(createdWorkers).toHaveLength(0)

    release()
    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created despite the page already being gone')
    const worker = createdWorkers[0] as FakeWorker
    await waitFor(() => inputEnded(worker), 'the end of stdin for the already-orphaned child')
    expect(worker.terminated).toBe(false) // the child still starts and keeps running (ADR-0046)
  })

  it('makes no Worker for a spawn that was killed while its program was on its way', async () => {
    let release: () => void = () => {}
    nextProgram.gate = new Promise((resolve) => { release = resolve })
    nextProgram.value = { kind: 'threaded' }
    const { page, hostSide } = pagePortPair()
    createChildHost({} as never).addPage(hostSide)
    const { message, childPage } = startChildMessage({ type: 'spawn', command: '/prog', args: [], env: {}, preopens: {} })
    let closed = false
    childPage.addEventListener('close', () => { closed = true })
    page.postMessage(message, [message.port])
    childPage.postMessage({ type: 'terminate' })
    await waitFor(() => loadProgram.mock.calls.length === 1, 'the load')
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    release()
    await waitFor(() => closed, 'the end of its port')
    expect(createdWorkers).toHaveLength(0)
  })

  it('a spawn whose program cannot be loaded replies failed, with no Worker started', async () => {
    nextProgram.error = Object.assign(new Error('spawn /missing ENOENT'), { code: 'ENOENT' })
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({ type: 'spawn', command: '/missing', args: [], env: {}, preopens: {} })
    page.postMessage(message, [message.port])

    const received: FromWorker[] = []
    childPage.onmessage = (event) => { received.push(event.data as FromWorker) }
    await waitFor(() => received.length === 1, 'a failed reply')
    expect(received[0]).toMatchObject({ type: 'failed', error: { code: 'ENOENT' } })
    expect(createdWorkers).toHaveLength(0)
  })

  it('carries a native program\'s "excluded" reason across the wire, not only its code', async () => {
    nextProgram.error = Object.assign(new Error('spawn /bin/native ENOEXEC: a native program'), { code: 'ENOEXEC', reason: 'excluded' })
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({ type: 'spawn', command: '/bin/native', args: [], env: {}, preopens: {} })
    page.postMessage(message, [message.port])

    const received: FromWorker[] = []
    childPage.onmessage = (event) => { received.push(event.data as FromWorker) }
    await waitFor(() => received.length === 1, 'a failed reply')
    expect(received[0]).toMatchObject({ type: 'failed', error: { code: 'ENOEXEC', reason: 'excluded' } })
  })

  it('refuses a forked module whose URL is off the host\'s own origin', async () => {
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({
      type: 'fork', url: 'https://evil.example/app.js', argv: [], env: {}, cwd: '/', serialization: 'json'
    })
    page.postMessage(message, [message.port])

    const received: FromWorker[] = []
    childPage.onmessage = (event) => { received.push(event.data as FromWorker) }
    await waitFor(() => received.length === 1, 'a failed reply')
    expect(received[0]).toMatchObject({ type: 'failed' })
    expect(createdWorkers).toHaveLength(0)
  })

  it('a terminate request stops the Worker and disposes its orivon server', async () => {
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({
      type: 'fork', url: `${HOST_ORIGIN}/app.js`, argv: [], env: {}, cwd: '/', serialization: 'json'
    })
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created')
    const worker = createdWorkers[0] as FakeWorker

    childPage.postMessage({ type: 'terminate' })
    await waitFor(() => worker.terminated, 'the Worker to be terminated')
  })

  it('a closed page port leaves the child running: relaying stops, stdin ends, and a fork is told to disconnect', async () => {
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({
      type: 'fork', url: `${HOST_ORIGIN}/app.js`, argv: [], env: {}, cwd: '/', serialization: 'json'
    })
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created')
    const worker = createdWorkers[0] as FakeWorker

    childPage.close() // the page went away -- ordinary, not a kill

    await waitFor(
      () => inputEnded(worker) &&
        worker.posted.some((p) => (p.message as ToWorker).type === 'disconnect'),
      'stdin-end and disconnect to reach the still-running Worker'
    )
    expect(worker.terminated).toBe(false) // the child keeps running

    // Output the Worker sends afterwards is never thrown at a closed port.
    expect(() => { worker.emit({ type: 'output', stream: 'stdout', data: new Uint8Array([1]) }) }).not.toThrow()
  })

  it('an orphaned child\'s output is acknowledged rather than left to block its next write', async () => {
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({
      type: 'fork', url: `${HOST_ORIGIN}/app.js`, argv: [], env: {}, cwd: '/', serialization: 'json'
    })
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created')
    const worker = createdWorkers[0] as FakeWorker

    childPage.close() // the page went away while a write may already be waiting on an ack that will now never arrive from it

    const acksOf = (stream: string): number => worker.posted.filter((p) => {
      const m = p.message as ToWorker
      return m.type === 'ack' && m.stream === stream
    }).length
    // Closing the port itself flushes one ack per stream, unblocking any write already waiting.
    await waitFor(() => acksOf('stdout') >= 1 && acksOf('stderr') >= 1, 'an immediate ack for each stream on close')

    // Every output message the child sends afterwards gets its own ack, not a relay to the dead port.
    worker.emit({ type: 'output', stream: 'stdout', data: new Uint8Array([1]) })
    await waitFor(() => acksOf('stdout') >= 2, 'a second ack for a second output message')
  })

  it('gives a threaded program its descriptor 3, and lets it go when the page port closes', async () => {
    nextProgram.value = { kind: 'threaded', bytes: new Uint8Array(), path: '/p' }
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({ type: 'spawn', command: '/p', args: ['/p'], env: {}, preopens: {}, pipes: [3] })
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created')
    const worker = createdWorkers[0] as FakeWorker
    expect(worker.posted[0]?.message).toMatchObject({ type: 'spawn', pipes: [3] })

    childPage.close()
    const posted = (): ToWorker[] => worker.posted.map((p) => p.message as ToWorker).filter((m) => m.type === 'pipe' || m.type === 'pipe-ack')
    // The program reads the end, and nothing it writes afterwards waits for a page that is gone.
    await waitFor(() => posted().length === 2, 'the end of input at descriptor 3')
    expect(posted()).toEqual([{ type: 'pipe', fd: 3 }, { type: 'pipe-ack', fd: 3, bytes: Infinity }])
  })

  it('tells a threaded program all that its start says, and hangs up its channel when the page port closes', async () => {
    nextProgram.value = { kind: 'threaded', bytes: new Uint8Array(), path: '/p' }
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const said = { pid: 41, ppid: 40, programs: '/tools/', ipc: 4, detached: true, terminal: { columns: 80, rows: 24 } } as const
    const { message, childPage } = startChildMessage({ type: 'spawn', command: '/p', args: ['/p'], env: {}, preopens: {}, ...said })
    page.postMessage(message, [message.port])
    await waitFor(() => createdWorkers.length === 1, 'the Worker to be created')
    const worker = createdWorkers[0] as FakeWorker
    expect(worker.posted[0]?.message).toMatchObject({ type: 'spawn', ...said })

    childPage.close()
    await waitFor(() => worker.posted.some((p) => (p.message as ToWorker).type === 'disconnect'), 'the channel to be hung up')
  })

  it('refuses a descriptor 3 pipe for a program that has none, with no Worker started', async () => {
    nextProgram.value = { kind: 'component', glue: `${HOST_ORIGIN}/prog.p2/prog.js`, base: `${HOST_ORIGIN}/prog.p2/` }
    const host = createChildHost({} as never)
    const { page, hostSide } = pagePortPair()
    host.addPage(hostSide)

    const { message, childPage } = startChildMessage({ type: 'spawn', command: '/prog', args: [], env: {}, preopens: {}, pipes: [3] })
    page.postMessage(message, [message.port])
    const received: FromWorker[] = []
    childPage.onmessage = (event) => { received.push(event.data as FromWorker) }
    await waitFor(() => received.length === 1, 'the refusal to reach the page')
    expect(received[0]).toMatchObject({ type: 'failed', error: { message: expect.stringContaining('has stdin, stdout and stderr only') as string } })
    expect(createdWorkers).toHaveLength(0)
  })
})
