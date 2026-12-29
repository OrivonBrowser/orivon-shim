// The Worker of a WASIX program's kernel in plain Node: the shipped script (worker/runtime-wasix.generated.json) in a
// `node:worker_threads` thread dressed as a Web Worker, whose own guests are threads of the same kind. It reads `data:` URLs
// and the addresses of `served`; one that ends in `/never` is never answered.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { Worker } from 'node:worker_threads'
import runtime from '../../runtime-wasix.generated.json'
import windowPart from '../../runtime-wasix-window.generated.json'
import type { FromWorker, ToWorker } from '../../protocol.js'

const DRESS = `import { parentPort, workerData, Worker as NodeWorker } from 'node:worker_threads'
globalThis.self = globalThis
globalThis.location = new URL(workerData.origin)
globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer)
globalThis.close = () => { parentPort.postMessage('closed') }
// Node keeps the locks of a thread that was ended: that a guest's Worker is gone is known from its end here.
const { locks } = navigator
const ended = []
const request = locks.request.bind(locks)
locks.request = async (name, ...rest) => {
  if (!String(name).startsWith('orivon.wasix.worker.')) return await request(name, ...rest)
  await Promise.all(ended)
  return rest.at(-1)()
}
const read = globalThis.fetch
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/never')) return await new Promise(() => {})
  if (String(url).startsWith('data:')) return await read(url)
  const body = workerData.served[String(url)]
  return body === undefined ? new Response('', { status: 404 }) : new Response(body)
}
globalThis.Worker = class {
  onmessage = null
  onerror = null
  addEventListener (type, hear) { this.#worker.on(type, (data) => { hear({ data }) }) }
  #worker = new NodeWorker(workerData.guest)
  constructor () {
    this.#worker.on('message', (data) => this.onmessage?.({ data }))
    this.#worker.on('error', (error) => this.onerror?.({ message: String(error.stack ?? error) }))
  }
  postMessage (message) { this.#worker.postMessage(message) }
  terminate () { ended.push(this.#worker.terminate()) }
}
parentPort.on('message', (data) => globalThis.onmessage?.({ data }))
`

const scripts = new Map<boolean, string>()
const unpacked = (packed: string): string => inflateRawSync(Buffer.from(packed, 'base64')).toString('utf8')

/** `window`: with the window part before the kernel's script, as worker/launch.ts joins them. */
function scriptFile (window: boolean): string {
  const made = scripts.get(window)
  if (made !== undefined) return made
  // A folder of this process's own: nobody else chooses what the Worker runs.
  const folder = mkdtempSync(join(tmpdir(), 'orivon-wasix-kernel-'))
  process.once('exit', () => { rmSync(folder, { recursive: true, force: true }) })
  const file = join(folder, 'kernel.mjs')
  writeFileSync(file, DRESS + (window ? unpacked(windowPart.packed) : '') + unpacked(runtime.packed))
  scripts.set(window, file)
  return file
}

export class NodeKernelWorker {
  onmessage: ((event: { readonly data: FromWorker }) => void) | null = null
  onerror: ((event: { readonly message?: string, preventDefault?: () => void }) => void) | null = null
  readonly #worker: Worker

  /** `served`: what the site answers, by the whole address. */
  constructor (origin: string, guest: string, served: Readonly<Record<string, Uint8Array>> = {}, window = false) {
    this.#worker = new Worker(scriptFile(window), { workerData: { origin, guest, served } })
    this.#worker.on('message', (data: FromWorker | 'closed') => { if (data === 'closed') { this.terminate(); return }
      this.onmessage?.({ data })
      if (data.type === 'over') this.terminate()
     })
    this.#worker.on('error', (error) => { this.onerror?.({ message: String(error.stack ?? error) }) })
  }

  addEventListener (_type: string, hear: (event: { readonly data: FromWorker }) => void): void {
    this.#worker.on('message', (data: FromWorker | 'closed') => { if (data !== 'closed') hear({ data }) })
  }

  postMessage (message: ToWorker, transfer?: Transferable[]): void {
    this.#worker.postMessage(message, transfer as never)
  }

  terminate (): void { void this.#worker.terminate() }
}
