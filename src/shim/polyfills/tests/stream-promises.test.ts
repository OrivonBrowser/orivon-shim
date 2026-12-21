// `stream/promises` is the `promises` object of the page's `stream`, so what Node's `stream/promises` takes, it takes:
// a generator or async function as a stage, `{ signal }` and `{ end }` options of `pipeline`, `{ signal }` of `finished`,
// and a stream already done. Each case runs Node's own beside the shim's and compares the outcome. The callback forms
// are held in src/shim/tests/support-claims.test.ts.

import { createRequire } from 'node:module'
import nodeStream from 'node:stream'
import * as nodePromises from 'node:stream/promises'
import { describe, expect, it } from 'vitest'
import promises, { finished, pipeline } from '../stream-promises.js'
import { pageStream } from '../../tests/support/page-stream.js'

type StreamModule = typeof import('node:stream')
type Kit = { stream: StreamModule, promises: typeof nodePromises }
const page: Kit = { stream: pageStream, promises: { pipeline, finished } as typeof nodePromises }
const node: Kit = { stream: nodeStream, promises: nodePromises }

/** What a promise does in the next 100 ms: how it settled and with what, or that it did not. */
async function fate (promise: Promise<unknown>): Promise<unknown> {
  const outcome = await Promise.race([
    promise.then((value) => ({ resolved: value }), (error: Error & { code?: string }) => ({ rejected: [error.name, error.code, error.message] })),
    new Promise<'pending'>((resolve) => setTimeout(() => { resolve('pending') }, 100))
  ])
  return outcome
}

function collector (kit: Kit): { sink: InstanceType<StreamModule['Writable']>, chunks: string[] } {
  const chunks: string[] = []
  const sink = new kit.stream.Writable({ write (chunk: Buffer | string, _encoding: unknown, done: () => void) { chunks.push(String(chunk)); done() } })
  return { sink, chunks }
}

const open = (kit: Kit): InstanceType<StreamModule['Readable']> => new kit.stream.Readable({ read () {} })

/** The same scenario under both, answers compared. */
async function both (scenario: (kit: Kit) => Promise<unknown>): Promise<void> {
  const shim = await scenario(page)
  const real = await scenario(node)
  expect(shim).toEqual(real)
}

describe('stream/promises is the promises of stream', () => {
  it('is the same object, with the same two members, as in Node', async () => {
    expect(promises).toBe(pageStream.promises)
    expect(Object.keys(promises).sort()).toEqual(Object.keys(nodeStream.promises).sort())
    expect(createRequire(import.meta.url)('node:stream/promises')).toBe(nodeStream.promises)
  })
})

describe('stream/promises pipeline', () => {
  it('takes streams: a source, a transform and a sink resolve with the transformed chunks', async () => {
    await both(async (kit) => {
      const { sink, chunks } = collector(kit)
      const upper = new kit.stream.Transform({ transform (chunk: Buffer | string, _encoding: unknown, done: (error: null, data: string) => void) { done(null, String(chunk).toUpperCase()) } })
      const settled = await fate(kit.promises.pipeline(kit.stream.Readable.from(['a', 'b']), upper, sink))
      return [settled, chunks]
    })
  })

  it('runs a generator stage', async () => {
    await both(async (kit) => {
      const { sink, chunks } = collector(kit)
      const stage = async function * (input: AsyncIterable<unknown>): AsyncGenerator<string> { for await (const chunk of input) yield `<${String(chunk)}>` }
      const settled = await fate(kit.promises.pipeline(kit.stream.Readable.from(['a', 'b']), stage as never, sink))
      return [settled, chunks]
    })
  })

  it('runs an async function as the last stage, and resolves with what it returns', async () => {
    await both(async (kit) => {
      const seen: string[] = []
      const stage = async (input: AsyncIterable<unknown>): Promise<string> => { for await (const chunk of input) seen.push(String(chunk)); return 'done' }
      const settled = await fate(kit.promises.pipeline(kit.stream.Readable.from(['a', 'b']), stage as never))
      return [settled, seen]
    })
  })

  it('takes an iterable as the source and a function in the middle', async () => {
    await both(async (kit) => {
      const { sink, chunks } = collector(kit)
      const settled = await fate(kit.promises.pipeline(['x', 'y'] as never, async function * (input: AsyncIterable<unknown>) { for await (const chunk of input) yield String(chunk).repeat(2) } as never, sink))
      return [settled, chunks]
    })
  })

  it('takes the array form', async () => {
    await both(async (kit) => {
      const { sink, chunks } = collector(kit)
      const settled = await fate(kit.promises.pipeline([kit.stream.Readable.from(['a']), sink] as never))
      return [settled, chunks]
    })
  })

  it('rejects with an AbortError when the { signal } of the options aborts, and destroys the streams', async () => {
    await both(async (kit) => {
      const controller = new AbortController()
      const source = open(kit)
      const { sink } = collector(kit)
      const waiting = fate(kit.promises.pipeline(source, sink, { signal: controller.signal }))
      controller.abort()
      return [await waiting, source.destroyed, sink.destroyed]
    })
  })

  it('rejects at once for a { signal } already aborted', async () => {
    await both(async (kit) => {
      const { sink } = collector(kit)
      return await fate(kit.promises.pipeline(open(kit), sink, { signal: AbortSignal.abort() }))
    })
  })

  it('leaves the last stream open with { end: false }', async () => {
    await both(async (kit) => {
      const { sink, chunks } = collector(kit)
      const settled = await fate(kit.promises.pipeline(kit.stream.Readable.from(['a']), sink, { end: false }))
      return [settled, chunks, sink.writableEnded]
    })
  })

  it('rejects with a stream\'s error', async () => {
    await both(async (kit) => {
      const failing = new kit.stream.Readable({ read () { this.destroy(new Error('boom')) } })
      const { sink } = collector(kit)
      return await fate(kit.promises.pipeline(failing, sink))
    })
  })
})

describe('stream/promises finished', () => {
  it('resolves for a stream that has already ended', async () => {
    await both(async (kit) => {
      const stream = new kit.stream.PassThrough()
      stream.resume()
      stream.end()
      await new Promise((resolve) => setTimeout(resolve, 20))
      return await fate(kit.promises.finished(stream))
    })
  })

  it('rejects with an AbortError when the { signal } aborts', async () => {
    await both(async (kit) => {
      const controller = new AbortController()
      const waiting = fate(kit.promises.finished(open(kit), { signal: controller.signal }))
      controller.abort()
      return await waiting
    })
  })

  it('rejects for a { signal } already aborted, an ended stream included', async () => {
    await both(async (kit) => {
      const ended = new kit.stream.PassThrough()
      ended.resume()
      ended.end()
      await new Promise((resolve) => setTimeout(resolve, 20))
      return [await fate(kit.promises.finished(open(kit), { signal: AbortSignal.abort() })), await fate(kit.promises.finished(ended, { signal: AbortSignal.abort() }))]
    })
  })

  it('takes { readable: false } to wait for the writable side only, and { signal: undefined } for no signal', async () => {
    await both(async (kit) => {
      const duplex = new kit.stream.PassThrough()
      const writableOnly = fate(kit.promises.finished(duplex, { readable: false }))
      duplex.end()
      const plain = new kit.stream.PassThrough()
      const noSignal = fate(kit.promises.finished(plain, { signal: undefined }))
      plain.end()
      plain.resume()
      return [await writableOnly, await noSignal]
    })
  })

  it('rejects a function in place of a stream', async () => {
    await both(async (kit) => await fate(kit.promises.finished(function notAStream () {} as never)))
  })
})
