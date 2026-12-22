// `Atomics.wait` on a page's main thread (page-wait.ts), beside Node's own on the same cases, and the calls a thread makes
// while the page waits. A page is stood in for by an `Atomics.wait` that refuses, as Chromium's does there; the threads are
// real ones.

import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'

const NODE_WAIT = Atomics.wait
const refusing = (): never => { throw new TypeError('Atomics.wait cannot be called in this context') }

async function page (): Promise<typeof import('../page-wait.js')> {
  vi.resetModules()
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.page-wait')]
  Atomics.wait = refusing
  const module = await import('../page-wait.js')
  module.mayBlock()
  return module
}

afterEach(() => { Atomics.wait = NODE_WAIT })

const outcome = (run: () => unknown): unknown => {
  try { return run() } catch (error) { return (error as Error).constructor.name }
}

const shared = (): Int32Array => new Int32Array(new SharedArrayBuffer(16))

const CASES: ReadonlyArray<readonly [string, (wait: any) => unknown]> = [
  ['an array that is not shared', (wait) => wait(new Int32Array(4), 0, 0, 0)],
  ['an array of another type', (wait) => wait(new Uint8Array(new SharedArrayBuffer(4)), 0, 0, 0)],
  ['an index past the end', (wait) => wait(shared(), 4, 0, 0)],
  ['a negative index', (wait) => wait(shared(), -1, 0, 0)],
  ['a value that is not there', (wait) => wait(shared(), 0, 1, 50)],
  ['a value read as a 32 bit integer', (wait) => wait(shared(), 0, 2 ** 32, 0)],
  ['no time', (wait) => wait(shared(), 0, 0, 0)],
  ['a negative time', (wait) => wait(shared(), 0, 0, -5)],
  ['a short time', (wait) => wait(shared(), 0, 0, 15)],
  ['a BigInt64Array', (wait) => wait(new BigInt64Array(new SharedArrayBuffer(16)), 1, 0n, 1)],
  ['a BigInt64Array given a number', (wait) => wait(new BigInt64Array(new SharedArrayBuffer(16)), 0, 0, 1)]
]

describe('a page\'s Atomics.wait', () => {
  it.each(CASES)('answers %s as Node does', async (_name, run) => {
    const node = outcome(() => run(NODE_WAIT))
    const { waitOnPage } = await page()
    expect(outcome(() => run(waitOnPage))).toEqual(node)
  })

  it('lasts as long as asked', async () => {
    const { waitOnPage } = await page()
    const from = performance.now()
    expect(waitOnPage(shared(), 0, 0, 40)).toBe('timed-out')
    expect(performance.now() - from).toBeGreaterThanOrEqual(40)
  })

  it('ends when a thread changes the value', async () => {
    const { waitOnPage } = await page()
    const cell = shared()
    const thread = new Worker(`
      const { workerData, parentPort } = require('node:worker_threads')
      setTimeout(() => { Atomics.store(workerData, 0, 1); Atomics.notify(workerData, 0) }, 30)
    `, { eval: true, workerData: cell })
    expect(waitOnPage(cell, 0, 0, 5000)).toBe('ok')
    await thread.terminate()
  })

  it('refuses a wait with no limit where nothing could end it, naming the cause', async () => {
    const { waitOnPage } = await page()
    expect(() => waitOnPage(shared(), 0, 0)).toThrow(/cannot start until the page's code returns/)
    // The value no longer being there is answered first, as Node answers it.
    expect(waitOnPage(shared(), 0, 1)).toBe('not-equal')
  })
})

describe('a thread\'s calls while the page waits', () => {
  it('are answered inside the wait: files from the blocking twin, a file held open, and the rest after it', async () => {
    const wait = await page()
    const { serveOrivon } = await import('../orivon-server.js')
    const { createOrivonClient } = await import('../orivon-client.js')
    const asked: string[] = []
    const bytes = new TextEncoder().encode('from the page')
    wait.offerPageFs({
      fs: () => ({ stat: () => ({ size: bytes.length, isFile: true, isDirectory: false, mtimeMs: 1 }), readFile: () => bytes }) as never,
      forFiles: () => ({ open: () => ({ read: () => bytes, close: () => { asked.push('close') } }) }) as never,
      retried: (run) => run()
    })
    const orivon = { fs: { stat: async () => { asked.push('asynchronous stat') } }, app: { info: async () => 'later' } }
    const mail = wait.createPageMail()
    const { port1, port2 } = new MessageChannel()
    const server = serveOrivon(port1, orivon, undefined, mail)
    const client = createOrivonClient(port2, undefined, mail) as any
    let answered = 0
    const spin = (): void => { expect(wait.waitOnPage(shared(), 0, 0, 5)).toBe('timed-out') }

    const stat = client.fs.stat('a').then((value: unknown) => { answered++; return value })
    const opened = client.fs.open('a', 'r')
    const other = client.app.info()
    spin()
    expect(await stat).toMatchObject({ size: bytes.length })
    const file = await opened
    const read = file.read({ position: 0, length: 4 })
    spin()
    expect(await read).toEqual(bytes)
    const closed = file.close()
    spin()
    await closed
    await file.closed
    expect(await other).toBe('later')
    expect(asked).toEqual(['close'])
    expect(answered).toBe(1)
    await server.dispose()
    port2.close()
  })

  it('write and close inside the wait a file the thread opened before it', async () => {
    const wait = await page()
    const { serveOrivon } = await import('../orivon-server.js')
    const { createOrivonClient } = await import('../orivon-client.js')
    const asked: string[] = []
    wait.offerPageFs({
      fs: () => ({}) as never,
      forFiles: () => ({ open: () => ({ write: () => { asked.push('write'); return { bytesWritten: 1 } }, close: () => { asked.push('close') } }) }) as never,
      retried: (run) => run()
    })
    // The page's asynchronous open, whose file's write and close would settle only once the page's code returns.
    const orivon = { fs: { open: async () => { asked.push('asynchronous open'); return { write: async () => await new Promise(() => {}), close: async () => await new Promise(() => {}) } } } }
    const mail = wait.createPageMail()
    const { port1, port2 } = new MessageChannel()
    const server = serveOrivon(port1, orivon, undefined, mail)
    const client = createOrivonClient(port2, undefined, mail) as any
    const file = await client.fs.open('log', 'a')
    let settled = false
    const done = file.write({ data: new Uint8Array([1]) }).then(async () => { await file.close(); settled = true })
    expect(wait.waitOnPage(shared(), 0, 0, 5)).toBe('timed-out')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(wait.waitOnPage(shared(), 0, 0, 5)).toBe('timed-out')
    await done
    expect(settled).toBe(true)
    expect(asked).toEqual(['write', 'close'])
    await server.dispose()
    port2.close()
  })
})
