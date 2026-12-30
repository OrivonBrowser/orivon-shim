// A page and its site's child host as the browser runs them: two realms that share neither `BroadcastChannel` nor Web
// Locks, and a message port between them. `node apart-process.mjs <folder>`: `page.js` there is the page's bundle,
// `host.mjs` the child host's (../../../worker/host.ts), and `files/` what `orivon.fs` is over. Each realm is a thread,
// its channels and locks prefixed with its partition's name; a child is a thread the host makes. What the page logs is
// printed, until a line that is `END`.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isMainThread, MessageChannel, parentPort, threadId, Worker, workerData } from 'node:worker_threads'

const ORIGIN = 'https://app.test'
const self = fileURLToPath(import.meta.url)

if (isMainThread) {
  const folder = process.argv[2]
  const { port1, port2 } = new MessageChannel()
  const start = (role, port) => new Worker(self, { workerData: { role, folder, port }, transferList: [port] })
  const threads = [start('host', port1), start('page', port2)]
  for (const thread of threads) {
    thread.on('error', (error) => { console.log(String(error.stack)); process.exit(1) })
    thread.on('message', (line) => { if (line === 'END') process.exit(0); console.log(line) })
  }
} else if (workerData.role === 'child') await child()
else await realm()

/** Makes this thread a realm of `partition`: its channels and locks, its address, and a `Worker` that is one more thread there. */
function divide (partition, folder) {
  const Whole = globalThis.BroadcastChannel
  globalThis.BroadcastChannel = class BroadcastChannel extends Whole { constructor (name) { super(`${partition}:${name}`) } }
  const { locks } = globalThis.navigator
  const own = { request: (name, ...rest) => locks.request(`${partition}:${name}`, ...rest), query: async () => ({ held: [], pending: [] }) }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { platform: 'Linux x86_64', hardwareConcurrency: 4, locks: own } })
  globalThis.self = globalThis
  globalThis.location = new URL(`${ORIGIN}/`)
  const events = new EventTarget()
  globalThis.addEventListener = events.addEventListener.bind(events)
  globalThis.removeEventListener = events.removeEventListener.bind(events)
  let blobs = 0
  globalThis.Blob = class { constructor (parts) { this.text = parts.join('') } }
  globalThis.URL = class extends URL {
    static createObjectURL (blob) {
      const file = join(folder, `${partition}-${String(threadId)}-${String(blobs++)}.mjs`)
      if (!existsSync(file)) writeFileSync(file, blob.text)
      return file
    }
  }
  globalThis.Worker = class {
    onmessage = null
    onerror = null
    #thread
    constructor (file) {
      this.#thread = new Worker(self, { workerData: { role: 'child', partition, folder, file } })
      this.#thread.on('message', (data) => { this.onmessage?.({ data }) })
      this.#thread.on('error', (error) => { this.onerror?.({ message: String(error.stack), preventDefault () {} }) })
    }

    postMessage (message, transfer) {
      const url = message.url === undefined ? {} : { url: pathToFileURL(join(folder, new URL(message.url).pathname)).href }
      this.#thread.postMessage({ ...message, ...url }, transfer)
    }

    addEventListener (type, hear) { if (type === 'message') this.#thread.on('message', (data) => { hear({ data }) }) }
    terminate () { void this.#thread.terminate() }
  }
}

/** A child's Worker, or a thread's: the runtime's text in a thread of the same partition. */
async function child () {
  const { file, partition, folder } = workerData
  divide(partition, folder)
  const port = parentPort
  const quiet = () => {}
  globalThis.console = Object.fromEntries(Object.keys(console).map((name) => [name, quiet]))
  globalThis.postMessage = (message, transfer) => { port.postMessage(message, transfer) }
  globalThis.close = () => { port.close(); exit(0) }
  const { exit } = process
  delete globalThis.process
  // What arrives before the runtime listens waits for it.
  const early = []
  port.on('message', (data) => { if (globalThis.onmessage == null) early.push(data); else globalThis.onmessage({ data }) })
  await import(pathToFileURL(file).href)
  for (const data of early) globalThis.onmessage({ data })
}

async function realm () {
  const { role, folder, port } = workerData
  divide(role, folder)
  const { orivonOver } = await import(pathToFileURL(join(folder, 'orivon.mjs')).href)
  const orivon = await orivonOver(join(folder, 'files'))
  globalThis.fetch = async (address) => {
    const file = join(folder, new URL(address, ORIGIN).pathname)
    return existsSync(file) ? new Response(readFileSync(file)) : new Response(null, { status: 404 })
  }
  const say = parentPort
  if (role === 'host') {
    // The host is a preload, which has a `process` of Electron's.
    const { createChildHost } = await import(pathToFileURL(join(folder, 'host.mjs')).href)
    createChildHost(orivon).addPage(port)
    return
  }
  globalThis.console = { ...console, log: (...parts) => { say.postMessage(parts.join(' ')) }, error: (...parts) => { say.postMessage(`error: ${parts.join(' ')}`) } }
  globalThis.window = globalThis
  globalThis.document = new EventTarget()
  globalThis.orivon = orivon
  delete globalThis.process
  await import(pathToFileURL(join(folder, 'globals.mjs')).href)
  // What the preload puts there (Orivon's src/preload/expose-child-host-connect.ts).
  const children = new Map()
  globalThis[Symbol.for('orivon:children')] = {
    start: async (start, onMessage) => {
      const id = String(children.size)
      const { port1: near, port2: far } = new MessageChannel()
      near.onmessage = ({ data }) => { onMessage(data) }
      children.set(id, near)
      port.postMessage({ type: 'start-child', port: far, start, extra: [] }, [far])
      return id
    },
    send: (id, message) => { children.get(id)?.postMessage(message) },
    kill: (id) => { children.get(id)?.postMessage({ type: 'terminate' }); children.get(id)?.close(); children.delete(id) }
  }
  await import(pathToFileURL(join(folder, 'page.js')).href)
}
