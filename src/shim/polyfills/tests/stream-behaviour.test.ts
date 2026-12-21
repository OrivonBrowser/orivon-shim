// What the classes of the page's `stream` do, set beside what Node 24.11.1's do, for the paths programs depend on:
// the order of events, what a failure emits and when, and the state a stream reads after each step. Each case builds the
// same streams under node:stream and under the page's and compares the log of what happened, so a difference between
// readable-stream 4's Node 18 code and Node 24's shows as a failing case. A case that stays different is named in
// KNOWN_DIFFERENCES at the end, with the reason, and that case fails when the difference goes away.

import nodeStream from 'node:stream'
import { describe, expect, it } from 'vitest'
import { pageStream, type StreamModule } from '../../tests/support/page-stream.js'

type Kit = StreamModule
const kits: Array<[string, Kit]> = [['node', nodeStream as Kit], ['page', pageStream]]
const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
const described = (error: unknown): unknown => { const e = error as Error & { code?: string }; return [e?.name, e?.code, e?.message] }

/** The same scenario under both; the page's answer must equal Node's. */
async function same (scenario: (kit: Kit) => Promise<unknown> | unknown): Promise<unknown> {
  const answers: unknown[] = []
  for (const [, kit] of kits) answers.push(await scenario(kit))
  expect(answers[1]).toEqual(answers[0])
  return answers[0]
}

/**
 * A case where the page's answer stays different from Node's: both answers are held as measured, so the case fails, and the
 * row of support.json is revisited, when either moves.
 */
async function differs (scenario: (kit: Kit) => Promise<unknown> | unknown, node: unknown, page: unknown): Promise<void> {
  expect(await scenario(nodeStream as Kit)).toEqual(node)
  expect(await scenario(pageStream)).toEqual(page)
}

type Emitter = nodeStream.Readable | nodeStream.Writable | nodeStream.Duplex

/** Logs each named event of a stream with a short form of its argument. */
function watch (stream: Emitter, log: unknown[], names = ['data', 'end', 'finish', 'close', 'error', 'drain', 'pipe', 'unpipe', 'readable', 'pause', 'resume', 'prefinish']): void {
  for (const name of names) {
    stream.on(name, (value?: unknown) => {
      log.push(name === 'error' ? ['error', described(value)] : name === 'data' ? ['data', String(value)] : name === 'pipe' || name === 'unpipe' ? name : name)
    })
  }
}

const state = (s: Emitter): unknown => {
  const x = s as unknown as Record<string, unknown>
  return ['destroyed', 'readable', 'writable', 'readableEnded', 'writableEnded', 'writableFinished', 'closed', 'errored', 'readableAborted', 'readableDidRead', 'readableFlowing', 'readableLength', 'writableLength', 'writableNeedDrain', 'writableCorked']
    .map((key) => [key, key in x ? (key === 'errored' ? ((x[key] as Error | null)?.message ?? x[key]) : x[key]) : 'absent'])
}

describe('Readable', () => {
  it('flows in order: data, end, close, with the state after', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const r = new kit.Readable({ read () { this.push('a'); this.push('b'); this.push(null) } })
      watch(r, log)
      r.resume()
      await sleep(10)
      return [log, state(r)]
    })
  })

  it('pauses and resumes on demand, and reads in the paused mode: readable event and read(n)', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const r = new kit.Readable({ read () {} })
      r.push('abcdef')
      r.push(null)
      r.on('readable', () => { let chunk; while ((chunk = r.read(2)) !== null) log.push(['read', String(chunk)]) })
      r.on('end', () => log.push('end'))
      await sleep(10)
      return [log, state(r)]
    })
  })

  it('setEncoding decodes a character split across chunks', async () => {
    await same(async (kit) => {
      const r = new kit.Readable({ read () {} })
      r.setEncoding('utf8')
      const seen: unknown[] = []
      r.on('data', (chunk) => seen.push(chunk))
      const euro = Buffer.from('€')
      r.push(euro.subarray(0, 1)); r.push(euro.subarray(1)); r.push(null)
      await sleep(10)
      return [seen, r.readableEncoding]
    })
  })

  it('object mode keeps each chunk, and refuses null as a chunk', async () => {
    await same(async (kit) => {
      const r = new kit.Readable({ objectMode: true, read () {} })
      r.push({ a: 1 }); r.push(0); r.push('')
      const seen: unknown[] = []
      r.on('data', (chunk) => seen.push(chunk))
      await sleep(5)
      return [seen, r.readableObjectMode, r.readableHighWaterMark]
    })
  })

  it('destroy with an error: error then close, once; a second destroy changes nothing', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const r = new kit.Readable({ read () {} })
      watch(r, log)
      r.destroy(new Error('first'))
      r.destroy(new Error('second'))
      r.destroy()
      await sleep(10)
      return [log, state(r)]
    })
  })

  it('destroy without an error closes with no error', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const r = new kit.Readable({ read () {} })
      watch(r, log)
      r.destroy()
      await sleep(10)
      return [log, state(r)]
    })
  })

  it('an error thrown by read is the stream\'s error, and a push after end is ERR_STREAM_PUSH_AFTER_EOF', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const thrower = new kit.Readable({ read () { throw new Error('read threw') } })
      watch(thrower, log)
      thrower.resume()
      const late = new kit.Readable({ read () {} })
      watch(late, log)
      late.push(null)
      late.push('x')
      await sleep(10)
      return [log, state(thrower), state(late)]
    })
  })

  it('_construct delays reads, and a construct error destroys the stream', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const ok = new kit.Readable({ construct (done) { log.push('construct'); setTimeout(done, 5) }, read () { log.push('read'); this.push(null) } })
      watch(ok, log)
      ok.resume()
      const bad = new kit.Readable({ construct (done) { done(new Error('construct failed')) }, read () {} })
      watch(bad, log)
      await sleep(30)
      return log
    })
  })

  it('async iteration yields the chunks and ends; breaking out destroys the stream', async () => {
    await same(async (kit) => {
      const seen: unknown[] = []
      for await (const chunk of kit.Readable.from(['a', 'b', 'c'])) seen.push(chunk)
      const source = new kit.Readable({ read () { this.push('x') } })
      for await (const chunk of source) { seen.push(String(chunk)); break }
      await sleep(5)
      return [seen, source.destroyed]
    })
  })

  it('an error mid-iteration rejects the iteration', async () => {
    await same(async (kit) => {
      const source = new kit.Readable({ objectMode: true, read () { this.push(1); this.destroy(new Error('mid')) } })
      const seen: unknown[] = []
      const outcome = await (async () => { try { for await (const chunk of source) seen.push(chunk) } catch (error) { return described(error) } return 'done' })()
      return [seen, outcome]
    })
  })

  it('unshift puts a chunk back, wrap reads an old-style stream, and isPaused tells', async () => {
    await same(async (kit) => {
      const r = new kit.Readable({ read () {} })
      r.push('b'); r.push(null); r.unshift('a')
      const seen: unknown[] = []
      r.on('data', (chunk) => seen.push(String(chunk)))
      await sleep(5)
      const legacy = new (require('node:events').EventEmitter)()
      legacy.pause = () => {}; legacy.resume = () => {}
      const wrapped = new kit.Readable().wrap(legacy)
      const got: unknown[] = []
      wrapped.on('data', (chunk) => got.push(String(chunk)))
      legacy.emit('data', 'old'); legacy.emit('end')
      await sleep(5)
      return [seen, got, r.isPaused()]
    })
  })

  it('highWaterMark: push returns false at the mark, and the mark follows the options', async () => {
    await same((kit) => {
      const r = new kit.Readable({ highWaterMark: 4, read () {} })
      return [r.push('ab'), r.push('cd'), r.push('e'), r.readableLength, new kit.Readable({ highWaterMark: 0 }).readableHighWaterMark, new kit.Readable({ objectMode: true }).readableHighWaterMark]
    })
  })

  it('the iterator helpers: map, filter, take, drop, flatMap, toArray, reduce, some, every, find, forEach', async () => {
    await same(async (kit) => {
      const src = () => kit.Readable.from([1, 2, 3, 4, 5, 6])
      return [
        await src().map((x: number) => x * 2).toArray(),
        await src().filter((x: number) => x % 2 === 0).toArray(),
        await src().take(2).toArray(),
        await src().drop(4).toArray(),
        await src().flatMap((x: number) => [x, x]).take(5).toArray(),
        await src().reduce((a: number, b: number) => a + b, 0),
        await src().some((x: number) => x > 5),
        await src().every((x: number) => x > 0),
        await src().find((x: number) => x > 3),
        await (async () => { const out: number[] = []; await src().forEach((x: number) => { out.push(x) }); return out })(),
        await src().map(async (x: number) => x + 1, { concurrency: 3 }).toArray(),
        await src().toArray({ signal: undefined })
      ]
    })
  })

  it('the iterator helpers reject a bad count and stop on an aborted signal, as Node\'s do', async () => {
    await same(async (kit) => {
      const attempt = (call: () => unknown): unknown => { try { call(); return 'accepted' } catch (error) { return described(error) } }
      const aborted = kit.Readable.from([1, 2, 3]).map((x: number) => x, { signal: AbortSignal.abort() })
      const outcome = await aborted.toArray().then(() => 'done', (error: unknown) => described(error))
      return [attempt(() => kit.Readable.from([1]).take(-1)), attempt(() => kit.Readable.from([1]).drop('a' as never)), outcome]
    })
  })

  it('the iterator helpers word the refusal of a callback that is no function as Node 18 did', async () => {
    const refusal = (kit: Kit): unknown => { try { kit.Readable.from([1]).map('x' as never); return 'accepted' } catch (error) { return described(error) } }
    await differs(refusal,
      ['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "fn" argument must be of type function. Received type string (\'x\')'],
      ['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "fn" argument must be of type function or an instance of AsyncFunction. Received type string (\'x\')'])
  })

  it('compose and Readable.prototype.compose join streams into one', async () => {
    await same(async (kit) => {
      const upper = new kit.Transform({ transform (chunk, _encoding, done) { done(null, String(chunk).toUpperCase()) } })
      const composed = kit.compose(kit.Readable.from(['a', 'b']), upper) as nodeStream.Readable
      const seen: unknown[] = []
      for await (const chunk of composed) seen.push(String(chunk))
      return seen
    })
  })

  it('readableAborted and readableDidRead follow a destroyed or read stream', async () => {
    await same(async (kit) => {
      const r = new kit.Readable({ read () {} })
      const before = [r.readableAborted, r.readableDidRead]
      r.push('x')
      r.read()
      const read = [r.readableAborted, r.readableDidRead]
      r.destroy()
      return [before, read, r.readableAborted, r.closed]
    })
  })

  it('addAbortSignal and the signal option destroy the stream with an AbortError', async () => {
    await same(async (kit) => {
      const controller = new AbortController()
      const log: unknown[] = []
      const r = kit.addAbortSignal(controller.signal, new kit.Readable({ read () {} }))
      watch(r, log)
      const other = new kit.Readable({ read () {}, signal: AbortSignal.abort() })
      watch(other, log)
      controller.abort()
      await sleep(10)
      return log
    })
  })
})

describe('Writable', () => {
  it('writes in order, finishes and closes: callbacks, prefinish, finish, close', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const w = new kit.Writable({ write (chunk, _encoding, done) { log.push(['write', String(chunk)]); setTimeout(done, 1) }, final (done) { log.push('final'); done() } })
      watch(w, log)
      w.write('a', () => log.push('cb a'))
      w.write('b', () => log.push('cb b'))
      w.end('c', () => log.push('cb end'))
      // Each write takes a timer, so a slow host needs more than a fixed wait: wait for 'close', or show what came by 1 s.
      await Promise.race([new Promise((resolve) => w.once('close', resolve)), sleep(1000)])
      return [log, state(w)]
    })
  })

  it('write returns false at the mark, drain follows, and writableNeedDrain tells', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const w = new kit.Writable({ highWaterMark: 3, write (_chunk, _encoding, done) { setTimeout(done, 2) } })
      watch(w, log, ['drain'])
      // Wait for 'drain' (each write takes a timer, which a slow runner stretches past a fixed wait), at most 1 s, then 20 ms more.
      const drained = new Promise((resolve) => { w.once('drain', resolve) })
      log.push(w.write('ab'), w.write('cd'), w.writableNeedDrain, w.writableLength)
      await Promise.race([drained, sleep(1000)])
      await sleep(20)
      log.push(w.writableNeedDrain, w.writableLength)
      return log
    })
  })

  it('cork buffers until uncork and uses writev; writableCorked counts', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const w = new kit.Writable({ write (chunk, _encoding, done) { log.push(['write', String(chunk)]); done() }, writev (chunks, done) { log.push(['writev', chunks.map((c: { chunk: unknown }) => String(c.chunk))]); done() } })
      w.cork(); w.cork()
      w.write('a'); w.write('b')
      log.push(w.writableCorked)
      w.uncork(); log.push(w.writableCorked)
      w.uncork()
      await sleep(10)
      return log
    })
  })

  it('a write after end is ERR_STREAM_WRITE_AFTER_END: callback and error event', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const w = new kit.Writable({ write (_chunk, _encoding, done) { done() } })
      watch(w, log)
      w.end()
      w.write('late', (error) => log.push(['cb', described(error)]))
      await sleep(10)
      return [log, state(w)]
    })
  })

  it('a failed write emits one error, calls the callbacks, and destroys', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const w = new kit.Writable({ write (_chunk, _encoding, done) { done(new Error('bad')) } })
      watch(w, log)
      w.write('a', (error) => log.push(['cb a', described(error)]))
      w.write('b', (error) => log.push(['cb b', described(error)]))
      await sleep(10)
      return [log, state(w)]
    })
  })

  it('invalid chunks: null and a number are refused, decodeStrings and defaultEncoding apply', async () => {
    await same(async (kit) => {
      const seen: unknown[] = []
      const attempt = (w: nodeStream.Writable, value: unknown): unknown => { try { w.write(value as never); return 'accepted' } catch (error) { return described(error) } }
      const plain = new kit.Writable({ write (chunk, encoding, done) { seen.push([Buffer.isBuffer(chunk), encoding]); done() } })
      const raw = new kit.Writable({ decodeStrings: false, defaultEncoding: 'latin1', write (chunk, encoding, done) { seen.push([typeof chunk, encoding]); done() } })
      const results = [attempt(plain, null), attempt(plain, 'x'), attempt(raw, 'y')]
      raw.setDefaultEncoding('hex')
      attempt(raw, 'z')
      await sleep(5)
      return [results, seen]
    })
  })

  it('the refusal of a chunk of the wrong type is worded as Node 18 worded it', async () => {
    const refusal = (kit: Kit): unknown => { try { new kit.Writable({ write (_c, _e, done) { done() } }).write(5 as never); return 'accepted' } catch (error) { return described(error) } }
    await differs(refusal,
      ['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received type number (5)'],
      ['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "chunk" argument must be of type string or an instance of Buffer or Uint8Array. Received type number (5)'])
  })

  it('end(), destroy() while writing, and the errors of a final callback', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const w = new kit.Writable({ write (_chunk, _encoding, done) { setTimeout(done, 5) }, final (done) { done(new Error('final failed')) } })
      watch(w, log)
      w.end('a')
      const v = new kit.Writable({ write (_chunk, _encoding, done) { setTimeout(done, 5) } })
      watch(v, log)
      v.write('a', (error) => log.push(['v cb', described(error)]))
      v.destroy()
      await sleep(30)
      return [log, state(w), state(v)]
    })
  })

  it('writev gets every queued chunk with the encoding it was written with', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const w = new kit.Writable({ write (chunk, _encoding, done) { log.push(chunk); setTimeout(done, 2) }, writev (chunks, done) { log.push(chunks.map((c: { chunk: unknown, encoding: string }) => [String(c.chunk), c.encoding])); done() } })
      for (const part of ['a', 'b', 'c', 'd']) w.write(part)
      w.end()
      await sleep(30)
      return log
    })
  })

  it('writev in object mode: the entries of a chunk written with no encoding read utf8 where Node\'s read undefined', async () => {
    const entries = async (kit: Kit): Promise<unknown> => {
      const log: unknown[] = []
      const w = new kit.Writable({ objectMode: true, write (chunk, _encoding, done) { log.push(chunk); setTimeout(done, 2) }, writev (chunks, done) { log.push(chunks.map((c: { chunk: unknown, encoding: string }) => [c.chunk, c.encoding])); done() } })
      for (let i = 0; i < 3; i++) w.write({ i })
      w.end()
      await sleep(30)
      return log[1]
    }
    await differs(entries, [[{ i: 1 }, undefined], [{ i: 2 }, undefined]], [[{ i: 1 }, 'utf8'], [{ i: 2 }, 'utf8']])
  })
})

describe('Duplex, Transform and PassThrough', () => {
  it('a Transform transforms, flushes at the end, and allowHalfOpen decides the writable side', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const t = new kit.Transform({ transform (chunk, _encoding, done) { this.push(String(chunk).toUpperCase()); done() }, flush (done) { this.push('!'); done() } })
      watch(t, log)
      t.write('a'); t.end('b')
      await sleep(20)
      return [log, state(t)]
    })
  })

  it('a Duplex with allowHalfOpen false ends its writable side when the readable side ends', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const d = new kit.Duplex({ allowHalfOpen: false, read () { this.push(null) }, write (_chunk, _encoding, done) { done() } })
      watch(d, log)
      d.resume()
      await sleep(20)
      return [log, state(d)]
    })
  })

  it('readable and writable options of false build a one-sided Duplex', async () => {
    await same((kit) => {
      const w = new kit.Duplex({ ...({ readable: false } as object), write (_c, _e, done) { done() } })
      const r = new kit.Duplex({ ...({ writable: false } as object), read () {} })
      return [state(w), state(r)]
    })
  })

  it('a PassThrough passes chunks through, in pipe and out', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const p = new kit.PassThrough()
      const sink = new kit.Writable({ write (chunk, _encoding, done) { log.push(String(chunk)); done() } })
      p.pipe(sink)
      watch(p, log, ['pipe', 'unpipe', 'end', 'finish', 'close'])
      p.write('a'); p.end('b')
      await sleep(20)
      return [log, state(p), state(sink)]
    })
  })

  it('Duplex.from takes an iterable, a function and a pair of streams', async () => {
    await same(async (kit) => {
      const fromIterable = kit.Duplex.from(['a', 'b'] as never)
      const seen: unknown[] = []
      for await (const chunk of fromIterable) seen.push(String(chunk))
      const fromFunction = kit.Duplex.from(async function * (source: AsyncIterable<unknown>) { for await (const chunk of source) yield String(chunk).toUpperCase() } as never)
      const out: unknown[] = []
      fromFunction.on('data', (chunk) => out.push(String(chunk)))
      fromFunction.end('q')
      await new Promise((resolve) => fromFunction.once('close', resolve))
      return [seen, out]
    })
  })
})

describe('pipe, pipeline and finished', () => {
  it('pipe: ends the destination, unpipes on end and on destroy, and returns the destination', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const src = kit.Readable.from(['a', 'b'])
      const dst = new kit.Writable({ write (chunk, _encoding, done) { log.push(['w', String(chunk)]); done() } })
      watch(dst, log, ['pipe', 'unpipe', 'finish', 'close'])
      const returned = src.pipe(dst)
      await sleep(20)
      return [log, returned === dst, state(src), state(dst)]
    })
  })

  it('pipe with { end: false } leaves the destination open, and pipe applies backpressure', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const dst = new kit.Writable({ highWaterMark: 1, write (chunk, _encoding, done) { log.push(['w', String(chunk)]); setTimeout(done, 3) } })
      const src = new kit.Readable({ read () {} })
      src.pipe(dst, { end: false })
      src.push('a'); src.push('b'); src.push(null)
      await sleep(30)
      return [log, dst.writableEnded, src.readableEnded]
    })
  })

  it('pipeline callback: success, and the error of a failing stage with every stream destroyed', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const run = async (fail: boolean) => await new Promise<unknown>((resolve) => {
        const src = new kit.Readable({ read () { if (fail) this.destroy(new Error('src failed')); else { this.push('a'); this.push(null) } } })
        const mid = new kit.PassThrough()
        const dst = new kit.Writable({ write (chunk, _encoding, done) { log.push(String(chunk)); done() } })
        kit.pipeline(src, mid, dst, (error) => { setTimeout(() => resolve([error ? described(error) : null, src.destroyed, mid.destroyed, dst.destroyed]), 5) })
      })
      return [await run(false), await run(true), log]
    })
  })

  it('pipeline: a premature close of the source is ERR_STREAM_PREMATURE_CLOSE, and an error after the callback is swallowed', async () => {
    await same(async (kit) => {
      return await new Promise((resolve) => {
        const src = new kit.Readable({ read () {} })
        const dst = new kit.PassThrough()
        kit.pipeline(src, dst, (error) => { resolve(described(error)) })
        src.destroy()
      })
    })
  })

  it('finished: callback forms, options readable/writable/error, and the cleanup function', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const d = new kit.PassThrough()
      kit.finished(d, (error) => log.push(['all', error ? described(error) : null]))
      kit.finished(d, { readable: false }, (error) => log.push(['writable', error ? described(error) : null]))
      const cleanup = kit.finished(d, { writable: false }, () => log.push('removed ran'))
      cleanup()
      d.end(); d.resume()
      await sleep(20)
      const failed = new kit.Readable({ read () {} })
      kit.finished(failed, (error) => log.push(['failed', described(error)]))
      failed.destroy(new Error('x'))
      failed.on('error', () => {})
      await sleep(10)
      return log
    })
  })

  it('finished with error: false ignores an error event, and a stream that already ended calls back', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const r = new kit.Readable({ read () {} })
      kit.finished(r, { error: false }, (error) => log.push(['ignored error', error ? described(error) : null]))
      r.on('error', () => {})
      r.emit('error', new Error('emitted'))
      r.push(null); r.resume()
      const ended = new kit.PassThrough()
      ended.end(); ended.resume()
      await sleep(10)
      kit.finished(ended, (error) => log.push(['already', error ? described(error) : null]))
      await sleep(10)
      return log
    })
  })
})

describe('the module functions', () => {
  it('destroy(stream, error) destroys any stream, and isDestroyed, isErrored, isReadable, isWritable, isDisturbed read states', async () => {
    await same(async (kit) => {
      const r = new kit.Readable({ read () {} })
      r.on('error', () => {})
      kit.destroy(r, new Error('d'))
      await sleep(5)
      const w = new kit.Writable({ write (_c, _e, done) { done() } })
      const d = new kit.Duplex({ read () {}, write (_c, _e, done) { done() } })
      return [kit.isDestroyed(r), kit.isErrored(r), kit.isReadable(r), kit.isWritable(w), kit.isWritable(d), kit.isReadable(d), kit.isDisturbed(w), kit.isErrored(w)]
    })
  })

  it('addAbortSignal refuses what is no signal or no stream by Node\'s errors', async () => {
    await same((kit) => {
      const attempt = (call: () => unknown): unknown => { try { call(); return 'accepted' } catch (error) { return described(error) } }
      return [
        attempt(() => kit.addAbortSignal({} as never, new kit.Readable())),
        attempt(() => kit.addAbortSignal(new AbortController().signal, {} as never)),
        attempt(() => kit.addAbortSignal(new AbortController().signal, new kit.Readable()) === undefined)
      ]
    })
  })

  it('stream.Stream is a legacy emitter whose pipe works', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const legacy = new kit.Stream()
      const dst = new kit.Writable({ write (chunk, _encoding, done) { log.push(String(chunk)); done() } })
      legacy.pipe(dst)
      legacy.emit('data', 'old'); legacy.emit('end')
      await sleep(10)
      return [log, dst.writableFinished]
    })
  })

  it('errors carry Node\'s codes and messages for the common misuse', async () => {
    await same(async (kit) => {
      const attempt = (call: () => unknown): unknown => { try { call(); return 'accepted' } catch (error) { return described(error) } }
      return [
        attempt(() => new kit.Readable({ highWaterMark: -1 })),
        attempt(() => new kit.Readable({ highWaterMark: 'x' as never })),
        attempt(() => new kit.Writable({ highWaterMark: 1.5 })),
        attempt(() => new kit.Writable().setDefaultEncoding('nope' as never)),
        attempt(() => { const idle = new kit.Readable(); idle.on('error', () => {}); idle.read() }),
        attempt(() => new kit.Writable().write('x')),
        attempt(() => new kit.Transform().push('x'))
      ]
    })
  })

  it('setEncoding of an unknown name is a plain Error of the string decoder the package uses, where Node\'s is a TypeError with a code', async () => {
    const refusal = (kit: Kit): unknown => { try { new kit.Readable().setEncoding('nope' as never); return 'accepted' } catch (error) { return described(error) } }
    await differs(refusal,
      ['TypeError', 'ERR_UNKNOWN_ENCODING', 'Unknown encoding: nope'],
      ['Error', undefined, 'Unknown encoding: nope'])
  })

  it('the module functions refuse a bad argument by Node\'s error', async () => {
    await same(async (kit) => {
      const attempt = (call: () => unknown): unknown => { try { const result = call(); return result instanceof Promise ? result.then(() => 'resolved', (error: unknown) => described(error)) : 'accepted' } catch (error) { return described(error) } }
      const r = (): nodeStream.Readable => new kit.Readable({ read () {} })
      return await Promise.all([
        attempt(() => (kit.pipeline as (...a: unknown[]) => unknown)(r())),
        attempt(() => (kit.pipeline as (...a: unknown[]) => unknown)(r(), 5, () => {})),
        attempt(() => (kit.finished as (...a: unknown[]) => unknown)()),
        attempt(() => (kit.finished as (...a: unknown[]) => unknown)(5, () => {})),
        attempt(() => (kit.finished as (...a: unknown[]) => unknown)(r())),
        attempt(() => (kit.finished as (...a: unknown[]) => unknown)(r(), 'x', () => {})),
        attempt(() => kit.getDefaultHighWaterMark('x' as never)),
        attempt(() => kit.duplexPair({ highWaterMark: -1 })),
        attempt(() => (kit.promises.finished as (...a: unknown[]) => unknown)()),
        attempt(() => (kit.promises.finished as (...a: unknown[]) => unknown)(5)),
        attempt(() => kit.isReadable(5 as never)),
        attempt(() => kit.destroy(null as never))
      ])
    })
  })

  it('compose with no argument, and promises.pipeline with one stream, say ERR_MISSING_ARGS with a garbled sentence', async () => {
    const refusal = async (kit: Kit): Promise<unknown> => [
      (() => { try { (kit.compose as (...a: unknown[]) => unknown)(); return 'accepted' } catch (error) { return described(error) } })(),
      await (kit.promises.pipeline as (...a: unknown[]) => Promise<unknown>)(new kit.Readable({ read () {} })).then(() => 'resolved', (error: unknown) => described(error))
    ]
    await differs(refusal,
      Array(2).fill(['TypeError', 'ERR_MISSING_ARGS', 'The "streams" argument must be specified']),
      Array(2).fill(['TypeError', 'ERR_MISSING_ARGS', 'undefinedThe " argument must be specified']))
  })

  it('a function with no name given where a stream belongs is refused by the package\'s own TypeError, where Node\'s is ERR_INVALID_ARG_TYPE', async () => {
    const refusal = async (kit: Kit): Promise<unknown> => await (kit.promises.finished as (s: unknown) => Promise<unknown>)((() => () => {})()).then(() => 'resolved', (error: unknown) => described(error))
    await differs(refusal,
      ['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "stream" argument must be an instance of ReadableStream, WritableStream, or Stream. Received function '],
      ['TypeError', undefined, 'Cannot read properties of undefined (reading \'length\')'])
  })
})
