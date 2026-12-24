// Reference: Node on Linux.
// `child.send(message, handle)` and `process.send(message, handle)`: each documented use (support/send-handle.cjs) runs
// against a real Node child and against a forked Worker, and both observe the same. The child Worker holds a copy of the
// shim's modules of its own, as a real Worker does, over real loopback connections and datagrams.

import { fork as realFork } from 'node:child_process'
import * as clientDgram from 'node:dgram'
import * as realDgram from 'node:dgram'
import * as realHttp from 'node:http'
import * as clientNet from 'node:net'
import * as realNet from 'node:net'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UdpSocket } from '../../../contracts/handles.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { forkModules, workers } from './support/in-process-worker.js'
import shimDgram from '../../net/dgram.js'
import shimNet from '../../net/net.js'
import shimFs from '../../fs/fs.js'
import * as realFs from 'node:fs'
import { fork } from '../index.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

type Scenario = (forked: unknown, mods: unknown, client: unknown, dgramClient: unknown) => Promise<unknown>
const fixture = fileURLToPath(new URL('./support/send-handle.cjs', import.meta.url))
const suite = createRequire(import.meta.url)(fixture) as {
  child (proc: unknown, mods: unknown): void
  next (emitter: unknown, want: (message: unknown) => boolean): Promise<unknown>
  scenarios: Record<string, Scenario>
}
const ORIGIN = 'https://app.test'

/** orivon.net.udpBind over a real loopback socket. */
async function udpBind ({ port }: { port: number }): Promise<UdpSocket> {
  const raw = realDgram.createSocket('udp4')
  await new Promise<void>((resolve) => { raw.bind(port, '127.0.0.1', resolve) })
  let done = false
  return {
    id: 'udp',
    closed: new Promise<void>((resolve) => { raw.once('close', resolve) }),
    close: async () => { if (!done) { done = true; await new Promise<void>((resolve) => { raw.close(() => { resolve() }) }) } },
    localAddress: '127.0.0.1',
    localPort: raw.address().port,
    readable: new ReadableStream({
      start (controller) {
        raw.on('message', (data, from) => { controller.enqueue({ data: new Uint8Array(data), address: from.address, port: from.port, family: 'IPv4' }) })
        raw.once('close', () => { controller.close() })
      }
    }),
    writable: new WritableStream({
      write: async (datagram) => await new Promise<void>((resolve, reject) => { raw.send(datagram.data, datagram.port, datagram.address, (error) => { if (error === null) resolve(); else reject(error) }) })
    }),
    refusals: new ReadableStream()
  } as unknown as UdpSocket
}

beforeEach(() => {
  vi.stubGlobal('location', { origin: ORIGIN })
  const listen = listenViaRealSocket()
  vi.stubGlobal('orivon', { net: { listen: async (options: { port: number, scope: 'local' | 'network' }) => await listen(options), udpBind } })
})
afterEach(() => {
  for (const worker of workers.splice(0)) worker.terminate()
  vi.unstubAllGlobals()
  forkModules.clear()
})

async function inNode (name: string): Promise<unknown> {
  const forked = realFork(fixture)
  try {
    await suite.next(forked, (message) => message === 'ready')
    return await suite.scenarios[name]!(forked, { net: realNet, http: realHttp, dgram: realDgram }, clientNet, clientDgram)
  } finally {
    forked.kill()
  }
}

async function inShim (name: string): Promise<unknown> {
  const mods = { net: shimNet, dgram: shimDgram }
  forkModules.set(`${ORIGIN}/child.js`, async (scope) => {
    vi.resetModules()
    const own = { net: (await import('../../net/net.js')).default, dgram: (await import('../../net/dgram.js')).default, http: (await import('../../http/http.js')).default }
    suite.child(scope.process, own)
  })
  const forked = fork('/child.js')
  try {
    await suite.next(forked, (message) => message === 'ready')
    return await suite.scenarios[name]!(forked, mods, clientNet, clientDgram)
  } finally {
    forked.kill()
  }
}

describe.skipIf(!hasJspi)('a handle sent to the other end of a fork', () => {
  for (const name of Object.keys(suite.scenarios)) {
    it(`behaves as in Node: ${name}`, async () => {
      const real = await inNode(name)
      expect(await inShim(name)).toEqual(real)
    })
  }
})

const extra = createRequire(import.meta.url)(fileURLToPath(new URL('./support/extra-stdio.cjs', import.meta.url))) as typeof suite
const PIPES = Symbol.for('orivon.process.pipes')
const stdio = ['pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'ignore', 'ipc'] as const

describe.skipIf(!hasJspi)('a pipe past stderr', () => {
  for (const name of Object.keys(extra.scenarios)) {
    it(`behaves as in Node: ${name}`, async () => {
      const run = async (forked: unknown, mods: unknown): Promise<unknown> => {
        try {
          await extra.next(forked, (message) => message === 'ready')
          return await extra.scenarios[name]!(forked, mods, undefined, undefined)
        } finally {
          (forked as { kill (): void }).kill()
        }
      }
      const real = await run(realFork(fileURLToPath(new URL('./support/extra-stdio.cjs', import.meta.url)), { stdio: [...stdio] }), { fs: realFs, net: realNet })
      forkModules.set(`${ORIGIN}/child.js`, async (scope) => {
        // A Worker's global object is its own; here the descriptors are read off the test's.
        vi.stubGlobal(PIPES as unknown as string, (scope as unknown as Record<symbol, unknown>)[PIPES])
        vi.resetModules()
        extra.child(scope.process, { fs: (await import('../../fs/fs.js')).default, net: (await import('../../net/net.js')).default })
      })
      expect(await run(fork('/child.js', [], { stdio: [...stdio] }), { fs: shimFs, net: shimNet })).toEqual(real)
    })
  }
})
