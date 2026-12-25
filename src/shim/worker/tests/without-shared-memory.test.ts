// A site that is not cross-origin isolated has no `SharedArrayBuffer`: a page bundle that names `worker_threads` and
// `Atomics.wait`, and the generated Worker runtime every child runs in, still load there.

import { Worker } from 'node:worker_threads'
import { createContext, runInContext } from 'node:vm'
import esbuild from 'esbuild'
import { expect, it } from 'vitest'
import { shimEsbuildPlugin } from '../../tests/support/shim-esbuild-plugin.js'
import { runtimeSource } from './support/runtime-source.js'

it('a page that names worker_threads and Atomics.wait loads without SharedArrayBuffer', async () => {
  const built = await esbuild.build({
    stdin: { contents: "import { Worker, receiveMessageOnPort } from 'node:worker_threads'\nglobalThis.out = [typeof Worker, typeof receiveMessageOnPort, typeof Atomics.wait]\n", resolveDir: import.meta.dirname },
    bundle: true, format: 'iife', platform: 'browser', write: false, plugins: [shimEsbuildPlugin()], logLevel: 'silent'
  })
  const context = createContext({ TextDecoder, TextEncoder, URL, Blob, console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, performance, crypto: globalThis.crypto, MessageChannel, MessagePort, BroadcastChannel, AbortController, AbortSignal, EventTarget, Event, DOMException, structuredClone, document: new EventTarget(), orivon: {}, process })
  runInContext('delete globalThis.SharedArrayBuffer; globalThis.window = globalThis; globalThis.global = globalThis; globalThis.self = globalThis; window.addEventListener = () => {}; window.removeEventListener = () => {}', context)
  runInContext(built.outputFiles[0]!.text, context)
  expect((context as { out?: unknown }).out).toEqual(['function', 'function', 'function'])
}, 60_000)

it('the generated Worker runtime loads without SharedArrayBuffer', async () => {
  const scope = `import { parentPort as port } from 'node:worker_threads'
delete globalThis.SharedArrayBuffer
delete globalThis.process
const events = new EventTarget()
Object.assign(globalThis, { self: globalThis, close () {}, location: new URL('https://app.test/'), postMessage () {}, addEventListener: events.addEventListener.bind(events) })
`
  const code = `${scope}${runtimeSource}\n;port.postMessage(typeof globalThis.onmessage)`
  const thread = new Worker(new URL(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`))
  const loaded = await new Promise((resolve) => {
    thread.once('message', resolve)
    thread.once('error', (error) => { resolve(String(error)) })
  })
  await thread.terminate()
  expect(loaded).toBe('function')
}, 60_000)
