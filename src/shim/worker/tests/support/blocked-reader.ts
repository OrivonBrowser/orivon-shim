// The thread of port-blocked-read.test.ts: it blocks in `Atomics.wait` and reads its port, with Node's own
// `worker_threads` or with the shim's node-port.ts over the same web port.

import * as threads from 'node:worker_threads'
import { enableSynchronousPorts, receiveMessageOnPort, wrapPorts } from '../../node-port.js'

interface Port { on: (event: string, listener: (value: any) => void) => void }

const data = threads.workerData as { signal: SharedArrayBuffer, script: string, shim: boolean, port: unknown }
if (data.shim) enableSynchronousPorts()
const port = (data.shim ? wrapPorts(data.port) : data.port) as Port
const receive = (): { message: any } | undefined => data.shim ? receiveMessageOnPort(port) : threads.receiveMessageOnPort(port as never)
const cells = new Int32Array(data.signal)

/** Blocks until the writer has rung `ring` times. */
function wait (ring: number): void {
  while (Atomics.load(cells, 0) < ring) Atomics.wait(cells, 0, Atomics.load(cells, 0), 100)
}
const heard = (ring: number): void => { Atomics.store(cells, 1, ring) }

const short = (value: unknown): unknown => value instanceof Uint8Array && value.length > 16
  ? `bytes ${String(value.length)} ${String(value[0])}`
  : value instanceof ArrayBuffer ? [...new Uint8Array(value)] : value === undefined ? 'undefined' : value

function drain (log: unknown[]): void {
  for (let got = receive(); got !== undefined; got = receive()) log.push(short(got.message))
}

const scripts: Record<string, () => void> = {
  'one-by-one': () => {
    const log: unknown[] = []
    for (let ring = 1; ring <= 1000; ring++) {
      wait(ring)
      drain(log)
      heard(ring)
    }
    threads.parentPort?.postMessage(log)
  },
  'all-at-once': () => {
    const log: unknown[] = []
    wait(1)
    drain(log)
    threads.parentPort?.postMessage(log)
  },
  'with-port': () => {
    const name = (value: any): unknown => typeof value === 'object' && value !== null && 'port' in value ? 'port' : value
    const blocked: unknown[] = []
    const turned: unknown[] = []
    wait(1)
    let handed: Port | undefined
    for (let got = receive(); got !== undefined; got = receive()) {
      handed ??= got.message.port
      blocked.push(name(got.message))
    }
    const listen = (from: Port): void => { from.on('message', (value: unknown) => { turned.push(value) }) }
    if (handed !== undefined) listen(handed)
    port.on('message', (value: any) => {
      turned.push(name(value))
      if (typeof value === 'object' && value !== null && 'port' in value) listen(value.port)
    })
    setTimeout(() => { threads.parentPort?.postMessage({ blocked, turned }); process.exit(0) }, 200)
  },
  'then-listen': () => {
    const log: unknown[] = []
    wait(1)
    log.push(receive()?.message, receive()?.message)
    port.on('message', (value: unknown) => {
      log.push(['heard', value])
      if (value === 4) { threads.parentPort?.postMessage(log); process.exit(0) }
    })
    heard(1)
  }
}

threads.parentPort?.postMessage('ready')
scripts[data.script]?.()
