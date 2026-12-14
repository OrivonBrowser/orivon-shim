// `stream/promises` wraps the older stream package's callback `pipeline` and `finished`, so what that package takes,
// they take: streams only, and no AbortSignal. A generator or an async function as a stage, and `{ signal }` given to
// `pipeline` or to `finished`, are refused by name before the older package sees a stream: the promise rejects with an
// error that names the call and what to use, and no stream is touched. Node's own take all of them; its `{ signal }`
// rejects with an AbortError when the signal aborts. The callback forms are held in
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

  it('refuses a generator stage by name, where Node\'s runs it', async () => {
    const stage = async function * (input: AsyncIterable<unknown>): AsyncGenerator<unknown> { yield * input }
    const refused = await pipeline(openSource(), stage as never, sink()).catch((error: unknown) => error)
    expect(refused).toMatchObject({ name: 'OrivonShimError', api: 'stream/promises.pipeline', message: expect.stringMatching(/generator or async function/) })
    expect(await fate(nodePipeline(NodeReadable.from(['a']), stage, nodeSink()))).toBe('resolved')
  })

  it('refuses an async function stage by name, as the first, a middle and the last stage, where Node\'s runs it', async () => {
    const stage = async (input: AsyncIterable<unknown>): Promise<void> => { for await (const _chunk of input) { /* drained */ } }
    for (const call of [() => pipeline(stage as never, sink()), () => pipeline(openSource(), stage as never, sink()), () => pipeline(openSource(), stage as never)]) {
      expect(await call().catch((error: unknown) => error)).toMatchObject({ name: 'OrivonShimError', api: 'stream/promises.pipeline' })
    }
    expect(await fate(nodePipeline(NodeReadable.from(['a']), stage))).toBe('resolved')
  })

  it('refuses a final options object { signal } by name, which Node\'s takes', async () => {
    const controller = new AbortController()
    const refused = await pipeline(openSource(), sink(), { signal: controller.signal } as never).catch((error: unknown) => error)
    expect(refused).toMatchObject({ name: 'OrivonShimError', api: 'stream/promises.pipeline', message: expect.stringMatching(/options object/) })
    expect(await fate(nodePipeline(NodeReadable.from(['a']), nodeSink(), { signal: controller.signal }))).toBe('resolved')
  })

  it('refuses before it takes a stream: nothing is piped, listened to or destroyed', async () => {
    const source = openSource()
    const target = sink()
    const before = [source.listenerCount('error'), source.listenerCount('close'), target.listenerCount('error'), target.listenerCount('unpipe')]
    await pipeline(source, target, { signal: new AbortController().signal } as never).catch(() => undefined)
    expect([source.listenerCount('error'), source.listenerCount('close'), target.listenerCount('error'), target.listenerCount('unpipe')]).toEqual(before)
    expect([source.destroyed, target.destroyed, source.readableFlowing]).toEqual([false, false, null])
  })

  it('refuses any final options object by name, { end: false } among them, where Node\'s takes both', async () => {
    for (const options of [{ end: false }, { signal: undefined }, {}]) {
      expect(await pipeline(openSource(), sink(), options as never).catch((error: unknown) => error)).toMatchObject({ name: 'OrivonShimError', api: 'stream/promises.pipeline', message: expect.stringMatching(/options object/) })
    }
    expect(await fate(nodePipeline(NodeReadable.from(['a']), nodeSink(), { end: false }))).toBe('resolved')
  })

  it('takes the array form, and refuses a function stage inside it', async () => {
    expect(await fate(pipeline([pageStream.Readable.from(['a']), sink()] as never))).toBe('resolved')
    const stage = async function * (): AsyncGenerator<unknown> { yield 1 }
    expect(await pipeline([openSource(), stage, sink()] as never).catch((error: unknown) => error)).toMatchObject({ name: 'OrivonShimError', api: 'stream/promises.pipeline' })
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

  it('refuses { signal } by name at once, where Node\'s rejects with an AbortError when the signal aborts', async () => {
    const controller = new AbortController()
    const refused = await finished(openSource(), { signal: controller.signal } as never).catch((error: unknown) => error)
    expect(refused).toMatchObject({ name: 'OrivonShimError', api: 'stream/promises.finished', message: expect.stringMatching(/\{ signal \}/) })
    const nodeWaiting = nodeFinished(new NodeReadable({ read () {} }), { signal: controller.signal })
    controller.abort()
    await expect(nodeWaiting).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' })
  })

  it('refuses { signal } already aborted, and for a stream that has already ended', async () => {
    const ended = new pageStream.PassThrough()
    ended.resume()
    ended.end()
    await new Promise((resolve) => setTimeout(resolve, 10))
    for (const stream of [openSource(), ended]) {
      expect(await finished(stream, { signal: AbortSignal.abort() } as never).catch((error: unknown) => error)).toMatchObject({ name: 'OrivonShimError', api: 'stream/promises.finished' })
    }
  })

  it('hands the older package\'s other options on: { readable: false } waits for the writable side only', async () => {
    const duplex = new pageStream.PassThrough()
    const waiting = fate(finished(duplex, { readable: false } as never))
    duplex.end()
    expect(await waiting).toBe('resolved')
  })

  it('takes { signal: undefined } for no signal, as Node\'s does', async () => {
    const stream = new pageStream.PassThrough()
    const waiting = fate(finished(stream, { signal: undefined } as never))
    stream.end()
    stream.resume()
    expect(await waiting).toBe('resolved')
  })

  it('rejects a generator in place of a stream', async () => {
    const stage = async function * (): AsyncGenerator<unknown> { yield 1 }
    expect(await fate(finished(stage as never))).toBe('rejected')
  })
})
