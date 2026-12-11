// `stream/promises` wraps the older stream package's callback `pipeline` and `finished`, so what that package takes,
// they take: streams only. A generator or an async function as a stage is refused with a TypeError, and the options
// object `{ signal }` that ends a `pipeline` call is taken for a stream, so that call rejects. `finished` hands its
// options on and the older package ignores `signal`. Node's own take all of them. The callback forms are held in
// src/shim/tests/support-claims.test.ts.

import { Readable as NodeReadable, Writable as NodeWritable } from 'node:stream'
import { finished as nodeFinished, pipeline as nodePipeline } from 'node:stream/promises'
import { describe, expect, it } from 'vitest'
import { finished, pipeline } from '../stream-promises.js'
import { pageStream } from '../../tests/support/page-stream.js'

/** What a promise does in the next 60 ms. */
async function fate (promise: Promise<unknown>): Promise<'resolved' | 'rejected' | 'pending'> {
  return await Promise.race([promise.then(() => 'resolved' as const, () => 'rejected' as const), new Promise<'pending'>((resolve) => setTimeout(() => { resolve('pending') }, 60))])
}

const sink = (): InstanceType<typeof pageStream.Writable> => new pageStream.Writable({ write (_chunk: unknown, _encoding: unknown, done: () => void) { done() } })
const nodeSink = (): NodeWritable => new NodeWritable({ write (_chunk, _encoding, done) { done() } })

/**
 * A source that never ends. A call the older package refuses part-way leaves a callback on each stream it had already
 * taken, which throws when that stream closes; a source that stays open keeps the refusal this file reads the only
 * thing that happens.
 */
const openSource = (): InstanceType<typeof pageStream.Readable> => new pageStream.Readable({ read () {} })

describe('stream/promises pipeline', () => {
  it('takes streams: a source, a transform and a sink resolve', async () => {
    const source = pageStream.Readable.from(['a', 'b'])
    const upper = new pageStream.Transform({ transform (chunk: Buffer | string, _encoding: unknown, done: (error: null, data: string) => void) { done(null, String(chunk).toUpperCase()) } })
    expect(await fate(pipeline(source, upper, sink()))).toBe('resolved')
  })

  it('rejects a generator stage with a bare TypeError, where Node\'s runs it', async () => {
    const stage = async function * (input: AsyncIterable<unknown>): AsyncGenerator<unknown> { yield * input }
    const refused = await pipeline(openSource(), stage as never, sink()).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(TypeError)
    expect((refused as Error).message).toMatch(/is not a function/)
    expect(await fate(nodePipeline(NodeReadable.from(['a']), stage, nodeSink()))).toBe('resolved')
  })

  it('rejects an async function stage, where Node\'s runs it', async () => {
    const stage = async (input: AsyncIterable<unknown>): Promise<void> => { for await (const _chunk of input) { /* drained */ } }
    expect(await fate(pipeline(openSource(), stage as never))).toBe('rejected')
    expect(await fate(nodePipeline(NodeReadable.from(['a']), stage))).toBe('resolved')
  })

  it('rejects a final options object { signal }, which Node\'s takes', async () => {
    const controller = new AbortController()
    expect(await fate(pipeline(openSource(), sink(), { signal: controller.signal } as never))).toBe('rejected')
    expect(await fate(nodePipeline(NodeReadable.from(['a']), nodeSink(), { signal: controller.signal }))).toBe('resolved')
  })
})

describe('stream/promises finished', () => {
  it('resolves for a stream that has already ended, which the older package\'s own finished never reports', async () => {
    const stream = new pageStream.PassThrough()
    stream.resume()
    stream.end()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(await fate(finished(stream))).toBe('resolved')
  })

  it('is given { signal } and ignores it: the promise does not settle when the signal aborts, where Node\'s rejects', async () => {
    const controller = new AbortController()
    const waiting = fate(finished(openSource(), { signal: controller.signal } as never))
    const nodeWaiting = fate(nodeFinished(new NodeReadable({ read () {} }), { signal: controller.signal }))
    controller.abort()
    expect(await nodeWaiting).toBe('rejected')
    expect(await waiting).toBe('pending')
  })

  // FINDING: the table says stream/promises `pipeline` and `finished` "reject generator stages and { signal }". Only
  // pipeline does: finished hands { signal } to the older package, which ignores it, so the promise stays pending when
  // the signal is already aborted. Remove the `.fails` when finished rejects it, or the row is reworded.
  it.fails('finished rejects { signal }, as the table says', async () => {
    const aborted = AbortSignal.abort()
    expect(await fate(finished(openSource(), { signal: aborted } as never))).toBe('rejected')
  })

  it('rejects a generator in place of a stream', async () => {
    const stage = async function * (): AsyncGenerator<unknown> { yield 1 }
    expect(await fate(finished(stage as never))).toBe('rejected')
  })
})
