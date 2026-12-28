// worker_threads.Worker end to end in Node: the real Worker class, the real
// Worker runtime run in-process (support/in-process-worker.ts), and a real
// directory standing in for the broker (launch() always serves orivon.*,
// whether or not a thread's own module happens to call it).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { NodeMessagePort } from '../../worker/node-port.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../../worker/symbols.js'
import { Buffer } from '../../polyfills/buffer.js'
import { markAsUntransferable } from '../../untransferable.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import { fork } from '../fork.js'
import { hasChildHost } from '../host-client.js'
import { Worker } from '../thread.js'
import { failNext, forkModules, InProcessWorker, threadModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))
// Wraps the real function (never fakes it) so a call to it is still observable: the point is
// that a thread's own launchChild() call never reaches it at all -- `viaHost: false` short-
// circuits before `hasChildHost()` would ever run (F1's structural check replaced the old,
// cached `hostConnection()` this test used to spy on).
vi.mock('../host-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../host-client.js')>()
  return { ...actual, hasChildHost: vi.fn(actual.hasChildHost) }
})

const ORIGIN = 'https://thread-unit.test'

/** What runtime-thread.ts put on the thread's own scope, read the way the polyfill would. */
function threadGlobals (scope: object): WorkerThreadsGlobals {
  return (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
}

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  forkModules.clear()
  threadModules.clear()
  failNext.worker = false
  failNext.postMessage = false
  delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[THREAD_HUB_SYMBOL]
  await disk.cleanup()
})

describe('Worker', () => {
  it('gives the thread its workerData and threadId, reports the limits Node does, and round-trips a message as a value, not an event', async () => {
    threadModules.set(`${ORIGIN}/echo.js`, (scope) => {
      const globals = threadGlobals(scope)
      globals.parentPort.on('message', (value: unknown) => {
        globals.parentPort.postMessage({ echoed: value, workerData: globals.workerData, threadId: globals.threadId, resourceLimits: globals.resourceLimits })
      })
    })
    const worker = new Worker('/echo.js', { workerData: { size: 4 } })
    const reply = new Promise((resolve) => worker.once('message', resolve))
    worker.postMessage('ping')
    // The thread's own `resourceLimits` is the registered symbol's, which `worker_threads.resourceLimits` reads: Node's defaults, as a thread given no limit sees them.
    expect(await reply).toEqual({ echoed: 'ping', workerData: { size: 4 }, threadId: worker.threadId, resourceLimits: { maxYoungGenerationSizeMb: 192, maxOldGenerationSizeMb: 4096, codeRangeSizeMb: 0, stackSizeMb: 4 } })
    expect(worker.threadId).toBe(1)
    expect(worker.resourceLimits).toEqual({ maxYoungGenerationSizeMb: 192, maxOldGenerationSizeMb: 4096, codeRangeSizeMb: 0, stackSizeMb: 4 })
    await worker.terminate()
  })

  it('takes workerData and the transferred buffers as they are when `new Worker` is called, as Node does', async () => {
    const seen: unknown[] = []
    threadModules.set(`${ORIGIN}/slice.js`, (scope) => {
      const { parentPort, workerData } = threadGlobals(scope)
      parentPort.postMessage(workerData)
    })
    const options = { workerData: { id: 0 } }
    const buffer = new Uint8Array([7, 8]).buffer
    const threads = [1, 2].map((id) => { options.workerData.id = id; return new Worker('/slice.js', options) })
    const given = new Worker('/slice.js', { workerData: { buffer, list: [buffer] }, transferList: [buffer] })
    expect(buffer.byteLength).toBe(0)
    options.workerData.id = 9
    for (const worker of [...threads, given]) seen.push(await new Promise((resolve) => worker.once('message', resolve)))
    expect(seen.slice(0, 2)).toEqual([{ id: 1 }, { id: 2 }])
    const got = seen[2] as { buffer: ArrayBuffer, list: ArrayBuffer[] }
    expect([...new Uint8Array(got.buffer)]).toEqual([7, 8])
    expect(got.list[0]).toBe(got.buffer)
    await Promise.all([...threads, given].map(async (worker) => await worker.terminate()))
  })

  it('wraps a port that arrives in a message one level deep, the same wrapper for the same web port', async () => {
    threadModules.set(`${ORIGIN}/port.js`, (scope) => {
      const globals = threadGlobals(scope)
      globals.parentPort.on('message', (value: unknown) => {
        const { a, b } = value as { a: NodeMessagePort, b: NodeMessagePort }
        globals.parentPort.postMessage({ isPort: typeof a.postMessage === 'function', same: a === b })
      })
    })
    const worker = new Worker('/port.js')
    const channel = new MessageChannel()
    const reply = new Promise((resolve) => worker.once('message', resolve))
    worker.postMessage({ a: channel.port2, b: channel.port2 }, [channel.port2])
    expect(await reply).toEqual({ isPort: true, same: true })
    await worker.terminate()
  })

  it('exposes stdout and stderr as Readables even when neither option is set, as Node\'s Worker always does', async () => {
    threadModules.set(`${ORIGIN}/quiet-io.js`, (scope) => { threadGlobals(scope).parentPort.on('message', () => {}) })
    const worker = new Worker('/quiet-io.js')
    expect(worker.stdout).not.toBeNull()
    expect(worker.stderr).not.toBeNull()
    expect(worker.stdin).toBeNull()
    await worker.terminate()
  })

  it('throws DataCloneError synchronously from the constructor for workerData structured clone cannot carry, as Node\'s does', () => {
    let caught: unknown
    try {
      const worker = new Worker('/x.js', { workerData: { onDone () {} } })
      void worker
    } catch (error) {
      caught = error
    }
    expect((caught as { name?: string } | undefined)?.name).toBe('DataCloneError')
  })

  it("refuses a transferList that names the Buffer pool or any object marked untransferable, as Node's does, before it starts a thread", async () => {
    const pooled = Buffer.from('abc')
    const own = new ArrayBuffer(8)
    markAsUntransferable(own)
    threadModules.set(`${ORIGIN}/never-started.js`, () => {})
    const started = workers.length
    for (const transferList of [[pooled.buffer], [own]]) {
      let caught: unknown
      try { new Worker('/never-started.js', { transferList }) } catch (error) { caught = error }
      expect(caught).toBeInstanceOf(DOMException)
      expect(caught).toMatchObject({ name: 'DataCloneError', code: 25, message: 'Cannot transfer object of unsupported type.' })
    }
    expect(workers).toHaveLength(started)
    expect(pooled.buffer.byteLength).toBe(8192)
    expect(own.byteLength).toBe(8)

    // Its own channel to the thread refuses the same transfer, and the Buffer pool survives it.
    threadModules.set(`${ORIGIN}/quiet.js`, (scope) => { threadGlobals(scope).parentPort.on('message', () => {}) })
    const worker = new Worker('/quiet.js')
    expect(() => { worker.postMessage(pooled, [pooled.buffer]) }).toThrow(expect.objectContaining({ name: 'DataCloneError', code: 25 }) as Error)
    expect(() => { worker.postMessage(own, [own]) }).toThrow(expect.objectContaining({ name: 'DataCloneError', code: 25 }) as Error)
    expect(Buffer.from('still works').toString()).toBe('still works')
    await worker.terminate()
  })

  it('does not reject workerData over a port that is also named in transferList: the port is real and transferable, not something to clone', async () => {
    const { port1, port2 } = new MessageChannel()
    threadModules.set(`${ORIGIN}/take-port.js`, (scope) => { threadGlobals(scope).parentPort.on('message', () => {}) })
    let worker: Worker | undefined
    expect(() => { worker = new Worker('/take-port.js', { workerData: { port: port2 }, transferList: [port2] }) }).not.toThrow()
    await worker?.terminate()
    port1.close()
  })

  it('never leaks the Worker when the real send to it fails after construction already succeeded', async () => {
    failNext.postMessage = true
    threadModules.set(`${ORIGIN}/never-runs.js`, () => {})
    const worker = new Worker('/never-runs.js')
    const errored = new Promise((resolve) => worker.once('error', resolve))
    await errored
    expect(workers.at(-1)?.terminated).toBe(true)
  })

  it('never asks whether a child host exists to start: launchChild\'s viaHost:false short-circuits before hasChildHost() for a thread', async () => {
    threadModules.set(`${ORIGIN}/local-only.js`, (scope) => { threadGlobals(scope).parentPort.on('message', () => {}) })
    const worker = new Worker('/local-only.js')
    await new Promise((resolve) => worker.once('online', resolve))
    expect(hasChildHost).not.toHaveBeenCalled()
    await worker.terminate()
  })

  it('resolves terminate() with 1, as a killed thread exits in Node', async () => {
    threadModules.set(`${ORIGIN}/loop.js`, (scope) => { threadGlobals(scope).parentPort.on('message', () => {}) })
    const worker = new Worker('/loop.js')
    await new Promise((resolve) => worker.once('online', resolve))
    expect(await worker.terminate()).toBe(1)
  })

  it('ends on its own with code 0 once its last parentPort listener goes', async () => {
    threadModules.set(`${ORIGIN}/quiet.js`, (scope) => {
      const globals = threadGlobals(scope)
      const handler = (): void => {}
      globals.parentPort.on('message', handler)
      globals.parentPort.off('message', handler)
    })
    const worker = new Worker('/quiet.js')
    const code = await new Promise((resolve) => worker.once('exit', resolve))
    expect(code).toBe(0)
    // Node resolves terminate() on a thread that has already exited, with undefined.
    expect(await worker.terminate()).toBeUndefined()
  })

  it('reports process.exit(3) as its own exit code', async () => {
    threadModules.set(`${ORIGIN}/exits.js`, (scope) => { (scope.process as unknown as { exit: (code: number) => never }).exit(3) })
    const worker = new Worker('/exits.js')
    expect(await new Promise((resolve) => worker.once('exit', resolve))).toBe(3)
  })

  it('reaches \'error\' with the real Error, then \'exit\' 1, for an uncaught error', async () => {
    threadModules.set(`${ORIGIN}/throws.js`, () => { throw new Error('thread boom') })
    const worker = new Worker('/throws.js')
    const seen: string[] = []
    const error = new Promise((resolve) => worker.once('error', (err: Error) => { seen.push('error'); resolve(err) }))
    const exit = new Promise((resolve) => worker.once('exit', (code: number) => { seen.push('exit'); resolve(code) }))
    expect((await error as Error).message).toBe('thread boom')
    expect(await exit).toBe(1)
    expect(seen).toEqual(['error', 'exit'])
  })

  it('takes the filename and options as Node does: a bare relative path, a non-string with eval, a bad flag all throw at the call', () => {
    const message = (path: string): string => `The worker script or module filename must be an absolute path or a relative path starting with './' or '../'. Received "${path}"`
    expect(() => new Worker('foo.js')).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_WORKER_PATH', message: message('foo.js') }))
    expect(() => new Worker('')).toThrow(expect.objectContaining({ code: 'ERR_WORKER_PATH', message: message('') }))
    expect(() => new Worker(1 as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "filename" argument must be of type string or an instance of URL. Received type number (1)' }))
    expect(() => new Worker(undefined as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "filename" argument must be of type string or an instance of URL. Received undefined' }))
    expect(() => new Worker(new URL('file:///x.js'), { eval: true })).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_INVALID_ARG_VALUE', message: "The property 'options.eval' must be false when 'filename' is not a string. Received true" }))
    expect(() => new Worker('/x.js', { execArgv: ['--nope-flag'] })).toThrow(expect.objectContaining({ name: 'Error', code: 'ERR_WORKER_INVALID_EXEC_ARGV', message: 'Initiated Worker with invalid execArgv flags: --nope-flag' }))
    expect(() => new Worker('/x.js', { execArgv: 'x' as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "options.execArgv" property must be an instance of Array. Received type string (\'x\')' }))
    expect(() => new Worker('/x.js', { argv: 'x' as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "options.argv" property must be an instance of Array. Received type string (\'x\')' }))
    expect(() => new Worker('/x.js', { name: 1 as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "options.name" property must be of type string. Received type number (1)' }))
    expect(() => new Worker('/x.js', { env: 1 as never })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "options.env" property must be of type object or one of undefined, null, or worker_threads.SHARE_ENV. Received type number (1)' }))
    expect(() => new Worker('/x.js', null as never)).toThrow(TypeError)
    expect(() => new Worker('/x.js', { transferList: 'x' as never })).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
  })

  it('accepts a flag Node accepts and a relative path with a dot, and does nothing with either', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    threadModules.set(`${ORIGIN}/quiet.js`, () => {})
    for (const options of [{ execArgv: ['--no-warnings'] }, { execArgv: [] }, { trackUnmanagedFds: 'yes' as never }, { stdin: 'x' as never }, { resourceLimits: 'x' as never }]) {
      const worker = new Worker('./quiet.js', options)
      worker.on('error', () => {})
      await worker.terminate()
    }
    vi.restoreAllMocks()
  })

  it('ends with the thread: exit code, then threadId -1, threadName null and resourceLimits {} as Node\'s do, and a message posted after is dropped', async () => {
    threadModules.set(`${ORIGIN}/done.js`, () => {})
    const worker = new Worker('/done.js', { name: '  pool  ' })
    expect(worker.threadName).toBe('pool')
    const seen: unknown[] = []
    worker.on('exit', () => { seen.push([worker.threadId, worker.threadName, worker.resourceLimits]) })
    await new Promise((resolve) => worker.once('exit', resolve))
    expect(seen).toEqual([[-1, null, {}]])
    expect(() => { worker.postMessage('late') }).not.toThrow()
  })

  it('keeps a forked child alive while a ref\'d thread inside it runs, and lets it end once the thread does', async () => {
    let hosted: Worker | undefined
    threadModules.set(`${ORIGIN}/loop.js`, (scope) => { threadGlobals(scope).parentPort.on('message', () => {}) })
    forkModules.set(`${ORIGIN}/host.js`, (scope) => {
      // The in-process harness gives a fork its own scope object, not the real globalThis a real Worker realm would share with thread.ts's Worker class.
      (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL] = (scope as unknown as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
      hosted = new Worker('/loop.js')
      // Otherwise the open IPC channel alone would keep this fork running, and the test would prove nothing about the thread's own ref.
      ;(scope.process as unknown as { disconnect: () => void }).disconnect()
    })
    const child = fork('/host.js')
    let forkExited = false
    // Registered once, up front: the underlying ChildProcess 'exit' only ever fires once, and it may well fire while awaiting terminate() below.
    const exited = new Promise<number | null>((resolve) => { child.once('exit', (code: number | null) => { forkExited = true; resolve(code) }) })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(forkExited).toBe(false)
    await hosted?.terminate()
    expect(await exited).toBe(0)
  })

  it('releases a forked child\'s liveness ref even when the thread inside it never starts, since \'close\' fires but \'exit\' never does for a failed start', async () => {
    forkModules.set(`${ORIGIN}/host-failed-thread.js`, (scope) => {
      (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL] = (scope as unknown as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
      failNext.worker = true
      const doomed = new Worker('/never-runs.js')
      doomed.on('error', () => {})
      ;(scope.process as unknown as { disconnect: () => void }).disconnect()
    })
    const child = fork('/host-failed-thread.js')
    const exited = new Promise<number | null>((resolve) => { child.once('exit', (code: number | null) => { resolve(code) }) })
    expect(await exited).toBe(0)
  })

  it('does not resurrect a forked child\'s liveness ref by calling ref() after the thread has already exited, as Node\'s ref() post-exit is a no-op', async () => {
    let hosted: Worker | undefined
    threadModules.set(`${ORIGIN}/quick.js`, (scope) => { threadGlobals(scope).parentPort.on('message', () => {}) })
    forkModules.set(`${ORIGIN}/host-late-ref.js`, (scope) => {
      (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL] = (scope as unknown as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
      hosted = new Worker('/quick.js')
      ;(scope.process as unknown as { disconnect: () => void }).disconnect()
    })
    const child = fork('/host-late-ref.js')
    const exited = new Promise<number | null>((resolve) => { child.once('exit', (code: number | null) => { resolve(code) }) })
    // The fork's own module runs on a later microtask than fork() itself returns, the same as the
    // sibling test above: without this wait, `hosted` is still undefined and `hosted?.terminate()`
    // silently no-ops instead of actually exercising it.
    await vi.waitFor(() => { expect(hosted).toBeDefined() })
    await hosted?.terminate()
    hosted?.ref()
    expect(await exited).toBe(0)
  })
})
