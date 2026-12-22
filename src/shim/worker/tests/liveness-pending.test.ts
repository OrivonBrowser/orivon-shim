// What a Node child waits for that the platform answers with a bare promise: a read of the body `fetch` answered, and
// a WebAssembly compile. Node ends neither program early; a body nobody reads holds neither.

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Liveness, trackScope } from '../liveness.js'

const server = createServer((_, response) => { response.write('first'); setTimeout(() => { response.end(' second') }, 150) })
let url = ''
beforeAll(async () => {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`
})
afterAll(() => { server.closeAllConnections(); server.close() })

function tracked (): { liveness: Liveness, scope: { fetch: typeof fetch, WebAssembly: typeof WebAssembly } } {
  const liveness = new Liveness(() => {}, (run) => { setTimeout(run, 0) })
  const scope = { fetch: async (...args: Parameters<typeof fetch>) => await fetch(...args), WebAssembly: { ...WebAssembly, compile: WebAssembly.compile, instantiate: WebAssembly.instantiate, compileStreaming: WebAssembly.compileStreaming, instantiateStreaming: WebAssembly.instantiateStreaming } }
  trackScope(scope as unknown as Parameters<typeof trackScope>[0], liveness)
  return { liveness, scope: scope as never }
}

/** Reads `stream` to its end, saying whether the child was held at each wait for a piece. */
async function read (stream: ReadableStream<Uint8Array | string>, liveness: Liveness): Promise<{ text: string, held: boolean[] }> {
  const reader = stream.getReader()
  let text = ''
  const held: boolean[] = []
  for (;;) {
    const next = reader.read()
    held.push(!liveness.idle)
    const { done, value } = await next
    if (done) return { text, held }
    text += typeof value === 'string' ? value : Buffer.from(value).toString()
  }
}

const whole = 'first second'

it('holds nothing for a body nobody reads', async () => {
  const { liveness, scope } = tracked()
  const response = await scope.fetch(url)
  expect(liveness.idle).toBe(true)
  await response.body!.cancel()
})

it.each<[string, (response: Response) => ReadableStream<Uint8Array | string>]>([
  ['its reader', (response) => response.body!],
  ['a tee', (response) => { const [one, two] = response.body!.tee(); void two.cancel(); return one }],
  ['a pipeThrough', (response) => response.body!.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>)],
  ['the body of a clone', (response) => response.clone().body!],
  ['the body after a clone', (response) => { void response.clone().body!.cancel(); return response.body! }]
])('holds while a read through %s is pending, and lets go at the end', async (_, of) => {
  const { liveness, scope } = tracked()
  const { text, held } = await read(of(await scope.fetch(url)), liveness)
  expect(text).toBe(whole)
  expect(held.every(Boolean)).toBe(true)
  expect(liveness.idle).toBe(true)
})

it('holds while for await waits for a piece', async () => {
  const { liveness, scope } = tracked()
  const response = await scope.fetch(url)
  const iterator = (response.body as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]()
  let text = ''
  for (;;) {
    const next = iterator.next()
    expect(liveness.idle).toBe(false)
    const { done, value } = await next
    if (done === true) break
    text += Buffer.from(value).toString()
  }
  expect(text).toBe(whole)
  expect(liveness.idle).toBe(true)
})

it('holds while pipeTo of the body is under way', async () => {
  const { liveness, scope } = tracked()
  let text = ''
  const done = (await scope.fetch(url)).body!.pipeTo(new WritableStream({ write: (chunk) => { text += Buffer.from(chunk).toString() } }))
  expect(liveness.idle).toBe(false)
  await done
  expect(text).toBe(whole)
  expect(liveness.idle).toBe(true)
})

it('holds while a WebAssembly module is compiled or instantiated', async () => {
  const { liveness, scope } = tracked()
  const empty = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])
  const made = scope.WebAssembly.instantiate(empty)
  expect(liveness.idle).toBe(false)
  await made
  expect(liveness.idle).toBe(true)
  const compiled = scope.WebAssembly.compile(empty)
  expect(liveness.idle).toBe(false)
  await compiled
  expect(liveness.idle).toBe(true)
})
