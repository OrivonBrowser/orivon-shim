// A process that runs a page's bundle as a browser's main thread does: `node page-process.mjs <folder>`, whose
// `preamble.js` is the scope of a Worker's module (./thread-worker.ts) and `page.js` the bundle. `Atomics.wait` is refused;
// `new Worker` starts only once the realm that made it returns to its event loop, as a Web Worker does; and `orivon.fs`
// is the folder. What the page gives `report` is printed. A process of its own, since a test runner's module hooks hold
// a thread made by a thread until the main thread, which waits here, answers.

import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import { Worker } from 'node:worker_threads'

const folder = process.argv[2]
const at = (path) => join(folder, path)

const MAKER_SCOPE = `{
  const { parentPort, workerData, Worker: Thread } = require('node:worker_threads')
  const { existsSync, readFileSync, writeFileSync } = require('node:fs')
  const { join } = require('node:path')
  const { pathToFileURL } = require('node:url')
  globalThis.self = globalThis
  self.postMessage = (message, transfer) => { parentPort.postMessage(message, transfer) }
  parentPort.on('message', (data) => { self.onmessage({ data }) })
  globalThis.Worker = class {
    constructor (address) {
      const file = address + '.thread.mjs'
      if (!existsSync(file)) writeFileSync(file, readFileSync(join(workerData, 'preamble.js'), 'utf8') + readFileSync(address, 'utf8'))
      this.thread = new Thread(file)
      this.thread.on('message', (data) => { this.onmessage?.({ data, ports: [] }) })
      this.thread.on('error', (error) => { this.onerror?.({ message: String(error.stack), preventDefault () {} }) })
    }

    postMessage (message, transfer) {
      const url = message.url === undefined ? {} : { url: pathToFileURL(join(workerData, new URL(message.url).pathname)).href }
      this.thread.postMessage({ ...message, ...url }, transfer)
    }

    terminate () { void this.thread.terminate() }
  }
}
`

/** A Worker the page makes itself of a module, which is the Worker runtime. */
function moduleThread (address) {
  const file = `${address}.thread.mjs`
  writeFileSync(file, readFileSync(at('preamble.js'), 'utf8') + readFileSync(address, 'utf8'))
  return new Worker(file)
}

class WebWorker {
  onmessage = null
  onerror = null
  #thread
  #early = []
  #heard = []

  constructor (address, options = {}) {
    setTimeout(() => {
      this.#thread = options.type === 'module' ? moduleThread(address) : new Worker(MAKER_SCOPE + readFileSync(address, 'utf8'), { eval: true, workerData: folder })
      this.#thread.on('message', (data) => { this.onmessage?.({ data }); for (const hear of this.#heard) hear({ data }) })
      this.#thread.on('error', (error) => { this.onerror?.({ message: String(error.stack), preventDefault () {} }) })
      for (const [message, transfer] of this.#early) this.#thread.postMessage(message, transfer)
    }, 0)
  }

  postMessage (sent, transfer = []) {
    const message = sent.type === 'thread' ? { ...sent, url: pathToFileURL(at(new URL(sent.url).pathname)).href } : sent
    if (this.#thread === undefined) this.#early.push([message, transfer])
    else this.#thread.postMessage(message, transfer)
  }

  addEventListener (type, hear) { if (type === 'message') this.#heard.push(hear) }
  terminate () { void this.#thread?.terminate() }
}

/** A `blob:` address that a thread can read too: the text in a file. */
let blobs = 0
class PageBlob { constructor (parts) { this.source = parts.map((part) => typeof part === 'string' ? part : Buffer.from(part).toString('utf8')).join('') } }
/** What the page's own unpacking ends in: a blob of the kind above. */
class PageResponse extends Response { async blob () { return new PageBlob([await this.text()]) } }
class PageURL extends URL {
  static createObjectURL (blob) {
    const file = at(`blob-${String(blobs++)}`)
    writeFileSync(file, blob.source)
    return file
  }
}

const call = (run) => {
  try { return run() } catch (error) {
    throw Object.assign(new Error(error.message), { name: 'OrivonError', code: error.code === 'ENOENT' ? 'notFound' : 'invalid', platformCode: error.code })
  }
}
const twin = {
  stat: (path) => call(() => { const s = statSync(at(path)); return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs } }),
  readFile: (path) => call(() => new Uint8Array(readFileSync(at(path)))),
  writeFile: (path, data) => call(() => { writeFileSync(at(path), data) }),
  mkdir: (path, options) => call(() => { mkdirSync(at(path), options) }),
  readdir: (path) => call(() => readdirSync(at(path))),
  rm: (path, options) => call(() => { rmSync(at(path), options) }),
  rename: (from, to) => call(() => { renameSync(at(from), at(to)) })
}
const later = Object.fromEntries(Object.entries(twin).map(([name, run]) => [name, async (...args) => run(...args)]))
// orivon:locked-global -- a mark on the test double for the orivon object, built here before anything holds it
const orivon = Object.defineProperty({ version: 0, fs: { ...later, readFileSync: twin.readFile } }, Symbol.for('orivon.synchronous'), { value: { fs: twin } })

const context = createContext({
  TextDecoder, TextEncoder, URL: PageURL, Blob: PageBlob, console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, performance, crypto: globalThis.crypto,
  MessageChannel, MessagePort, MessageEvent, BroadcastChannel, AbortController, AbortSignal, EventTarget, Event, DOMException, structuredClone, process,
  SharedArrayBuffer, atob, ReadableStream, DecompressionStream, Response: PageResponse, document: new EventTarget(), location: { origin: 'https://app.test', href: 'https://app.test/' }, Worker: WebWorker, orivon,
  report: (answers) => { process.stdout.write(answers, () => { process.exit(0) }) }
})
runInContext("globalThis.window = globalThis; globalThis.global = globalThis; globalThis.self = globalThis; window.addEventListener = () => {}; window.removeEventListener = () => {}; Atomics.wait = () => { throw new TypeError('Atomics.wait cannot be called in this context') }", context)
runInContext(readFileSync(at('page.js'), 'utf8'), context)
