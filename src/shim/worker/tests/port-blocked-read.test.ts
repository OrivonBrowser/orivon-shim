// A thread blocked in `Atomics.wait` reads with `receiveMessageOnPort` what was posted while it waited. The same steps
// run on Node's own `worker_threads` and on the shim's ports over the same real threads: what each logs must be the same.

import { join } from 'node:path'
import { MessageChannel as NodeMessageChannel, Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { createMessageChannel, enableSynchronousPorts, unwrapPorts, unwrapTransferred } from '../node-port.js'

const SUPPORT = join(import.meta.dirname, 'support')
let reader = ''

beforeAll(async () => {
  enableSynchronousPorts()
  const built = await esbuild.build({ entryPoints: [join(SUPPORT, 'blocked-reader.ts')], bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent' })
  reader = built.outputFiles[0]?.text ?? ''
})

interface Writer { post: (value: unknown, transfer?: unknown[]) => void, channel: () => { port1: unknown, port2: unknown }, close: () => void }
type Kit = (workerData: { signal: SharedArrayBuffer, script: string }) => { writer: Writer, worker: Worker }

const node: Kit = (data) => {
  const { port1, port2 } = new NodeMessageChannel()
  const worker = new Worker(reader, { eval: true, workerData: { ...data, shim: false, port: port2 }, transferList: [port2 as never] })
  return { worker, writer: { post: (value, transfer) => { port1.postMessage(value, transfer as never) }, channel: () => new NodeMessageChannel(), close: () => { port1.close() } } }
}

const shim: Kit = (data) => {
  const { port1, port2 } = createMessageChannel()
  const raw = unwrapPorts(port2)
  const worker = new Worker(reader, { eval: true, workerData: { ...data, shim: true, port: raw }, transferList: [unwrapTransferred(port2) as never] })
  return { worker, writer: { post: (value, transfer) => { port1.postMessage(value, transfer) }, channel: () => createMessageChannel(), close: () => { port1.close() } } }
}

/** Runs one script: the writer posts, rings `signal`, and the thread logs what it reads without ever turning its event loop. */
async function run (kit: Kit, script: string, write: (writer: Writer, ring: () => void, taken: () => Promise<void>) => Promise<void>): Promise<unknown> {
  const signal = new SharedArrayBuffer(8)
  const cells = new Int32Array(signal)
  const { worker, writer } = kit({ signal, script })
  const done = new Promise<unknown>((resolve, reject) => { worker.on('message', (message) => { if (message !== 'ready') resolve(message) }); worker.once('error', reject) })
  await new Promise((resolve) => { worker.once('message', resolve) })
  const ring = (): void => { Atomics.add(cells, 0, 1); Atomics.notify(cells, 0) }
  /** Until the thread says it has read what the last ring announced. */
  const taken = async (): Promise<void> => {
    const rung = Atomics.load(cells, 0)
    while (Atomics.load(cells, 1) < rung) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  await write(writer, ring, taken)
  const log = await done
  writer.close()
  await worker.terminate()
  return log
}

async function both (script: string, write: Parameters<typeof run>[2]): Promise<unknown> {
  const expected = await run(node, script, write)
  expect(await run(shim, script, write)).toEqual(expected)
  return expected
}

describe('receiveMessageOnPort in a blocked thread', () => {
  it('reads 1000 messages waited for one by one', async () => {
    const log = await both('one-by-one', async (writer, ring, taken) => {
      for (let at = 0; at < 1000; at++) {
        writer.post({ at, map: new Map([[at, 'x']]), bytes: new Uint8Array([at & 255]) })
        ring()
        await taken()
      }
    })
    expect((log as unknown[]).length).toBe(1000)
  }, 60_000)

  it('reads what was posted before it looked, in order, 5 MB messages among them, and a transferred ArrayBuffer', async () => {
    await both('all-at-once', async (writer, ring) => {
      const buffer = new Uint8Array([9, 8, 7]).buffer
      writer.post('first')
      writer.post(new Uint8Array(5 * 1024 * 1024).fill(3))
      writer.post(undefined)
      writer.post(buffer, [buffer])
      for (let at = 0; at < 40; at++) writer.post(new Uint8Array(3 * 1024 * 1024).fill(at))
      writer.post(`last, ${String(buffer.byteLength)}`)
      ring()
    })
  }, 60_000)

  it('keeps order across a message that only the web port can carry, which it reads once the event loop has turned', async () => {
    const run2 = async (kit: Kit): Promise<unknown> => await run(kit, 'with-port', async (writer, ring) => {
      const { port1, port2 } = writer.channel()
      writer.post('before')
      writer.post({ port: port2 }, [port2])
      writer.post('after')
      ring()
      ;(port1 as { postMessage: (v: unknown) => void }).postMessage('through the handed port')
    })
    const log = await run2(shim) as { blocked: unknown[], turned: unknown[] }
    // Node reads all three at once. Here a port arrives only by event, so the blocked read stops at it, in order.
    expect(log.blocked).toEqual(['before'])
    expect(log.turned).toEqual(['port', 'after', 'through the handed port'])
    expect(await run2(node)).toEqual({ blocked: ['before', 'port', 'after'], turned: ['through the handed port'] })
  }, 30_000)

  it('delivers each message once to a listener that started after some were read blocked', async () => {
    await both('then-listen', async (writer, ring, taken) => {
      writer.post(1)
      writer.post(2)
      writer.post(3)
      ring()
      await taken()
      writer.post(4)
    })
  }, 30_000)
})

