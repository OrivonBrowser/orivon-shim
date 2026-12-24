// A thread whose only work is a connect by path to a server the page listens on: it runs until the connection is closed,
// as Node's does, and no earlier. Run on Node's `net` and on the shim's.

import * as nodeFs from 'node:fs'
import * as nodeNet from 'node:net'
import * as nodeOs from 'node:os'
import * as nodePath from 'node:path'
import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import { connect, createServer } from '../../net/net.js'
import type { Socket } from '../../net/socket.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL } from '../symbols.js'
import { THREAD_HUB_SYMBOL } from '../thread-hub.js'

vi.mock('../launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-local-connect.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, ENVIRONMENT_DATA_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

/** What Node does: the server accepts, the thread reads the greeting, and exits once the server has ended the connection. */
async function onNode (): Promise<unknown[]> {
  const folder = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'local-connect-'))
  const path = nodePath.join(folder, 's')
  const log: unknown[] = []
  const server = nodeNet.createServer((socket) => { log.push('accepted'); setTimeout(() => { socket.end('hello') }, 100) })
  await new Promise<void>((resolve) => { server.listen(path, resolve) })
  const worker = new nodeWorkerThreads.Worker(
    "const { workerData, parentPort } = require('node:worker_threads'); const s = require('node:net').connect({ path: workerData }); " +
    "s.on('data', (d) => require('node:fs').writeFileSync(workerData + '.got', d))", { eval: true, workerData: path })
  const code = await new Promise<number>((resolve) => { worker.on('exit', resolve) })
  log.push('exit', code, nodeFs.readFileSync(`${path}.got`, 'utf8'))
  server.close()
  nodeFs.rmSync(folder, { recursive: true, force: true })
  return log
}

// Both ends are in one realm here, where the page's accepted end would hold the thread too: it is unref'd.
async function onShim (): Promise<unknown[]> {
  const log: unknown[] = []
  let got = ''
  const path = '/tmp/thread-local-connect.sock'
  const server = createServer((socket: Socket) => { log.push('accepted'); socket.unref(); setTimeout(() => { socket.end('hello') }, 100) })
  await new Promise<void>((resolve) => { server.listen(path, () => { resolve() }) })
  threadModules.set(`${ORIGIN}/app.js`, async (scope) => {
    const slot = globalThis as Record<symbol, unknown>
    slot[FORK_LIVENESS_SYMBOL] = (scope as unknown as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
    connect({ path }).on('data', (data: Uint8Array) => { got += String(data) })
  })
  const worker = new Worker('/app.js')
  const code = await new Promise((resolve) => { worker.on('exit', resolve) })
  log.push('exit', code, got)
  server.close()
  return log
}

describe('a thread whose only work is a connect by path', () => {
  // Node connects to no socket file on Windows.
  it.skipIf(process.platform === 'win32')('runs until the connection has ended, as Node\'s does', async () => {
    const node = await onNode()
    expect(node).toEqual(['accepted', 'exit', 0, 'hello'])
    expect(await onShim()).toEqual(node)
  })

  it('lets the thread end once the socket is unref\'d, while it is still connecting', async () => {
    const path = '/tmp/thread-local-unref.sock'
    const server = createServer((socket: Socket) => { socket.unref(); socket.on('error', () => {}) })
    await new Promise<void>((resolve) => { server.listen(path, () => { resolve() }) })
    threadModules.set(`${ORIGIN}/app.js`, async (scope) => {
      const slot = globalThis as Record<symbol, unknown>
      slot[FORK_LIVENESS_SYMBOL] = (scope as unknown as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
      connect({ path }).unref()
    })
    const worker = new Worker('/app.js')
    expect(await new Promise((resolve) => { worker.on('exit', resolve) })).toBe(0)
    server.close()
  })
})
