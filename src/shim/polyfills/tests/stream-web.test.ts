// `Readable`, `Writable` and `Duplex` `fromWeb` and `toWeb` (polyfills/stream-web.ts): readable-stream 4 leaves them as stubs
// that throw. Each case builds the same thing under node:stream and under the page's and compares what it did: the chunks, the
// order of events, and the error of a bad argument or a failing stream, name, code and message.

import nodeStream from 'node:stream'
import { beforeAll, describe, expect, it } from 'vitest'
import { hostStreamsAsLinux } from '../../tests/support/linux-stream-defaults.js'
import { pageStream } from '../../tests/support/page-stream.js'

type Kit = typeof nodeStream
const kits: Array<[string, Kit]> = [['node', nodeStream], ['page', pageStream]]
beforeAll(hostStreamsAsLinux)
const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const text = (value: unknown): unknown => value instanceof Uint8Array ? new TextDecoder().decode(value) : value

/** The same scenario under both; the page's answer must equal Node's. */
async function same (scenario: (kit: Kit) => Promise<unknown> | unknown): Promise<unknown> {
  const answers: unknown[] = []
  for (const [, kit] of kits) answers.push(await scenario(kit))
  expect(answers[1]).toEqual(answers[0])
  return answers[0]
}

const described = (error: unknown): unknown => { const e = error as Error & { code?: string }; return [e.name, e.code, e.message] }
const attempt = (call: () => unknown): unknown => { try { call(); return 'accepted' } catch (error) { return described(error) } }

function webReadable (chunks: unknown[], fail?: Error): ReadableStream {
  let index = 0
  return new ReadableStream({
    pull (controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++])
      else if (fail !== undefined) controller.error(fail)
      else controller.close()
    }
  })
}

function webWritable (log: unknown[], options: { fail?: Error, slow?: boolean } = {}): WritableStream {
  return new WritableStream({
    async write (chunk) {
      if (options.slow === true) await sleep(5)
      if (options.fail !== undefined) throw options.fail
      log.push(text(chunk))
    },
    close () { log.push('<close>') },
    abort (reason) { log.push(`<abort ${String(reason)}>`) }
  })
}

async function readAll (reader: ReadableStreamDefaultReader): Promise<unknown[]> {
  const out: unknown[] = []
  for (;;) {
    const step = await reader.read().catch((error: unknown) => ({ done: true, value: described(error) }))
    if (step.done) { if (step.value !== undefined) out.push(step.value); return out }
    out.push(text(step.value))
  }
}

function events (stream: nodeStream.Readable | nodeStream.Writable | nodeStream.Duplex, names: string[], log: unknown[]): void {
  for (const name of names) stream.on(name, (value?: unknown) => { log.push(name === 'data' ? ['data', String(value)] : name === 'error' ? ['error', described(value)] : name) })
}

describe('Readable.fromWeb', () => {
  it('reads the chunks of a ReadableStream, then ends and closes', async () => {
    const log = await same(async (kit) => {
      const log: unknown[] = []
      const readable = kit.Readable.fromWeb(webReadable([bytes('a'), bytes('bc')]) as never)
      events(readable, ['data', 'end', 'close', 'error'], log)
      await new Promise((resolve) => readable.once('close', resolve))
      return [log, readable.readableObjectMode, readable.readableHighWaterMark]
    })
    expect((log as unknown[][])[0]).toEqual([['data', 'a'], ['data', 'bc'], 'end', 'close'])
  })

  it('takes objectMode, encoding and highWaterMark', async () => {
    await same(async (kit) => {
      const objects = kit.Readable.fromWeb(webReadable([{ n: 1 }, { n: 2 }]) as never, { objectMode: true, highWaterMark: 4 })
      const seen: unknown[] = []
      for await (const item of objects) seen.push(item)
      const encoded = kit.Readable.fromWeb(webReadable([bytes('é')]) as never, { encoding: 'utf8' })
      const strings: unknown[] = []
      for await (const item of encoded) strings.push(item)
      return [seen, strings, objects.readableHighWaterMark, encoded.readableEncoding]
    })
  })

  it('destroys with the error a ReadableStream errors with', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const readable = kit.Readable.fromWeb(webReadable([bytes('a')], new Error('boom')) as never)
      events(readable, ['data', 'end', 'close', 'error'], log)
      await new Promise((resolve) => readable.once('close', resolve))
      return [log, readable.errored?.message, readable.destroyed]
    })
  })

  it('cancels the ReadableStream when the Readable is destroyed', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const source = new ReadableStream({ pull (controller) { controller.enqueue(bytes('x')) }, cancel (reason) { log.push(`cancel ${String(reason)}`) } })
      const readable = kit.Readable.fromWeb(source as never)
      readable.on('error', (error) => log.push(['error', described(error)]))
      await new Promise((resolve) => readable.once('data', resolve))
      readable.destroy(new Error('stop'))
      await sleep(20)
      return log
    })
  })

  it('refuses what is no ReadableStream, a bad encoding and a bad option by the error of Node\'s', async () => {
    await same((kit) => [
      attempt(() => kit.Readable.fromWeb({} as never)),
      attempt(() => kit.Readable.fromWeb(undefined as never)),
      attempt(() => kit.Readable.fromWeb(new WritableStream() as never)),
      attempt(() => kit.Readable.fromWeb(webReadable([]) as never, { encoding: 'nope' as never })),
      attempt(() => kit.Readable.fromWeb(webReadable([]) as never, { objectMode: 'yes' as never })),
      attempt(() => kit.Readable.fromWeb(webReadable([]) as never, 5 as never)),
      attempt(() => kit.Readable.fromWeb(webReadable([]) as never, null as never))
    ])
  })
})

describe('Readable.toWeb', () => {
  it('gives a ReadableStream of the chunks, and closes when the Readable ends', async () => {
    await same(async (kit) => {
      const web = kit.Readable.toWeb(kit.Readable.from([Buffer.from('a'), Buffer.from('b')], { objectMode: false }))
      return [await readAll(web.getReader() as never), web.constructor.name]
    })
  })

  it('counts chunks in object mode and bytes otherwise, for the strategy', async () => {
    await same(async (kit) => {
      const objects = kit.Readable.toWeb(kit.Readable.from([{ a: 1 }, { a: 2 }]))
      const bytesMode = kit.Readable.toWeb(new kit.PassThrough({ highWaterMark: 7 }))
      const seen = await readAll(objects.getReader() as never)
      const reader = (bytesMode as ReadableStream).getReader()
      return [seen, typeof reader.read]
    })
  })

  it('errors the ReadableStream with the error the Readable is destroyed with', async () => {
    await same(async (kit) => {
      let sent = false
      const source = new kit.Readable({ read () { if (sent) return; sent = true; this.push('a'); setTimeout(() => this.destroy(new Error('gone')), 5) } })
      const web = kit.Readable.toWeb(source)
      return await readAll(web.getReader() as never)
    })
  })

  it('maps a premature close to an AbortError, as Node\'s does', async () => {
    await same(async (kit) => {
      const source = new kit.Readable({ read () {} })
      const web = kit.Readable.toWeb(source)
      const reading = readAll(web.getReader() as never)
      source.destroy()
      return await reading
    })
  })

  it('destroys the Readable when the ReadableStream is cancelled', async () => {
    await same(async (kit) => {
      const source = new kit.Readable({ read () { this.push('x') }, highWaterMark: 4 })
      const web = kit.Readable.toWeb(source)
      const reader = web.getReader()
      await reader.read()
      await reader.cancel(new Error('enough'))
      await sleep(10)
      return [source.destroyed, source.errored?.message]
    })
  })

  it('gives a closed ReadableStream for a destroyed Readable, and refuses what is no Readable', async () => {
    await same(async (kit) => {
      const dead = new kit.Readable({ read () {} })
      dead.destroy()
      return [await readAll(kit.Readable.toWeb(dead).getReader() as never), attempt(() => kit.Readable.toWeb({} as never)), attempt(() => kit.Readable.toWeb(null as never))]
    })
  })
})

describe('Writable.fromWeb', () => {
  it('writes to a WritableStream, a string as its UTF-8 bytes, and closes it on end', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const writable = kit.Writable.fromWeb(webWritable(log) as never)
      writable.write('héllo')
      writable.write(Buffer.from('b'))
      writable.end('c')
      await new Promise((resolve) => writable.once('close', resolve))
      return [log, writable.writableHighWaterMark, writable.writableObjectMode]
    })
  })

  it('takes decodeStrings false, objectMode and a highWaterMark', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const writable = kit.Writable.fromWeb(webWritable(log) as never, { decodeStrings: false, objectMode: true, highWaterMark: 3 })
      writable.write('text')
      writable.write({ k: 1 })
      writable.end()
      await new Promise((resolve) => writable.once('close', resolve))
      return [log, writable.writableHighWaterMark]
    })
  })

  it('destroys with the error a write of the WritableStream fails with', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const writable = kit.Writable.fromWeb(webWritable(log, { fail: new Error('no') }) as never)
      events(writable, ['error', 'close', 'finish'], log)
      writable.write('x')
      await new Promise((resolve) => writable.once('close', resolve))
      return log
    })
  })

  it('aborts the WritableStream when the Writable is destroyed with an error', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const writable = kit.Writable.fromWeb(webWritable(log) as never)
      writable.on('error', () => {})
      writable.destroy(new Error('x'))
      await sleep(20)
      return log
    })
  })

  it('refuses what is no WritableStream and a bad option by the error of Node\'s', async () => {
    await same((kit) => [
      attempt(() => kit.Writable.fromWeb({} as never)),
      attempt(() => kit.Writable.fromWeb(new ReadableStream() as never)),
      attempt(() => kit.Writable.fromWeb(webWritable([]) as never, { decodeStrings: 1 as never })),
      attempt(() => kit.Writable.fromWeb(webWritable([]) as never, 'x' as never))
    ])
  })
})

describe('Writable.toWeb', () => {
  it('gives a WritableStream whose writes reach the Writable and whose close ends it', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const target = new kit.Writable({ write (chunk, _encoding, done) { log.push(String(chunk)); done() }, final (done) { log.push('<final>'); done() } })
      const web = kit.Writable.toWeb(target)
      const writer = web.getWriter()
      await writer.write(Buffer.from('a'))
      await writer.write(Buffer.from('b'))
      await writer.close()
      return [log, target.writableEnded, web.constructor.name]
    })
  })

  it('waits for drain: a write is not accepted again until the Writable drains', async () => {
    await same(async (kit) => {
      const order: string[] = []
      const target = new kit.Writable({ highWaterMark: 1, write (_chunk, _encoding, done) { setTimeout(done, 5) } })
      target.on('drain', () => order.push('drain'))
      const writer = kit.Writable.toWeb(target).getWriter()
      await writer.write(Buffer.from('aa'))
      order.push('first accepted')
      await writer.write(Buffer.from('b'))
      order.push('second accepted')
      return order
    })
  })

  it('errors the WritableStream when the Writable fails, and destroys the Writable on abort', async () => {
    await same(async (kit) => {
      const failing = new kit.Writable({ write (_chunk, _encoding, done) { done(new Error('bad write')) } })
      const writer = kit.Writable.toWeb(failing).getWriter()
      const outcome = await writer.write(Buffer.from('x')).then(() => 'written', (error: unknown) => described(error))
      const target = new kit.Writable({ write (_chunk, _encoding, done) { done() } })
      target.on('error', () => {})
      const second = kit.Writable.toWeb(target).getWriter()
      await second.abort(new Error('abort'))
      await sleep(5)
      return [outcome, target.destroyed, target.errored?.message]
    })
  })

  it('gives a closed WritableStream for a destroyed Writable, and refuses what is no Writable', async () => {
    await same(async (kit) => {
      const dead = new kit.Writable({ write (_chunk, _encoding, done) { done() } })
      dead.destroy()
      const web = kit.Writable.toWeb(dead)
      const closed = await web.getWriter().closed.then(() => 'closed', (error: unknown) => described(error))
      return [closed, attempt(() => kit.Writable.toWeb({} as never)), attempt(() => kit.Writable.toWeb(undefined as never))]
    })
  })
})

describe('Duplex.fromWeb and Duplex.toWeb', () => {
  it('reads from the pair\'s readable and writes to its writable', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const duplex = kit.Duplex.fromWeb({ readable: webReadable([bytes('in')]), writable: webWritable(log) } as never)
      const seen: unknown[] = []
      duplex.on('data', (chunk) => seen.push(String(chunk)))
      duplex.write('out')
      duplex.end()
      await new Promise((resolve) => duplex.once('close', resolve))
      return [seen, log]
    })
  })

  it('takes the options of a Duplex, and refuses a pair that is not one', async () => {
    await same((kit) => [
      attempt(() => kit.Duplex.fromWeb({} as never)),
      attempt(() => kit.Duplex.fromWeb({ readable: webReadable([]) } as never)),
      attempt(() => kit.Duplex.fromWeb({ readable: webReadable([]), writable: new WritableStream() } as never, { encoding: 'nope' as never })),
      attempt(() => kit.Duplex.fromWeb(null as never)),
      attempt(() => kit.Duplex.fromWeb({ readable: webReadable([]), writable: new WritableStream() } as never, { objectMode: 2 as never })),
      (() => { const d = kit.Duplex.fromWeb({ readable: webReadable([]), writable: new WritableStream() } as never, { allowHalfOpen: true, objectMode: true, highWaterMark: 2 }); return [d.allowHalfOpen, d.readableObjectMode, d.readableHighWaterMark, d.writableHighWaterMark] })()
    ])
  })

  it('Duplex.toWeb gives a readable and a writable that reach the Duplex', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const duplex = new kit.Duplex({ read () { this.push('from duplex'); this.push(null) }, write (chunk, _encoding, done) { log.push(String(chunk)); done() } })
      const { readable, writable } = kit.Duplex.toWeb(duplex)
      const writer = writable.getWriter()
      await writer.write(Buffer.from('to duplex'))
      await writer.close()
      return [await readAll(readable.getReader() as never), log, attempt(() => kit.Duplex.toWeb({} as never))]
    })
  })

  it('Duplex.from takes a ReadableStream and a pair of web streams', async () => {
    await same(async (kit) => {
      const fromReadable = kit.Duplex.from(webReadable([bytes('a'), bytes('b')]) as never)
      const seen: unknown[] = []
      for await (const chunk of fromReadable) seen.push(String(chunk))
      const log: unknown[] = []
      const fromPair = kit.Duplex.from({ readable: webReadable([bytes('c')]), writable: webWritable(log) } as never)
      const more: unknown[] = []
      fromPair.on('data', (chunk) => more.push(String(chunk)))
      fromPair.end('d')
      await new Promise((resolve) => fromPair.once('close', resolve))
      return [seen, more, log]
    })
  })
})

describe('web streams through the rest of stream', () => {
  it('pipeline, finished and Readable.from take a web stream where Node\'s do', async () => {
    await same(async (kit) => {
      const log: unknown[] = []
      const sink = new kit.Writable({ write (chunk, _encoding, done) { log.push(String(chunk)); done() } })
      await kit.promises.pipeline(webReadable([bytes('x'), bytes('y')]) as never, sink)
      const web = webReadable([bytes('z')])
      const fromIterable: unknown[] = []
      for await (const chunk of kit.Readable.from(web as never)) fromIterable.push(text(chunk))
      return [log, fromIterable]
    })
  })

  it('a Readable of the page and a ReadableStream round trip through fromWeb and toWeb', async () => {
    await same(async (kit) => {
      const back = kit.Readable.fromWeb(kit.Readable.toWeb(kit.Readable.from([Buffer.from('r'), Buffer.from('t')], { objectMode: false })) as never)
      const seen: unknown[] = []
      for await (const chunk of back) seen.push(String(chunk))
      return seen
    })
  })

  it('stays the same function on the second look: the statics are set once, with the arity of Node\'s', () => {
    for (const [, kit] of kits) {
      expect([kit.Readable.fromWeb.length, kit.Readable.toWeb.length, kit.Writable.fromWeb.length, kit.Writable.toWeb.length, kit.Duplex.fromWeb.length, kit.Duplex.toWeb.length]).toEqual([2, 2, 2, 1, 2, 1])
      expect(kit.Readable.fromWeb.name).toBe('')
    }
  })
})

describe('Writable.toWeb over a stream that is full', () => {
  // A wanted difference from Node 24.11.1, which reports the write as done and drops the chunk.
  it('writes each chunk after the drain, and rejects the write when the stream fails first', async () => {
    const log: unknown[] = []
    const target = new pageStream.Writable({
      highWaterMark: 4,
      write (chunk, _encoding, callback) { log.push(text(chunk)); setTimeout(callback, 5) }
    })
    target.write('first-chunk')
    const writer = pageStream.Writable.toWeb(target).getWriter()
    await writer.write(bytes('second'))
    await writer.write(bytes('third'))
    expect(log).toEqual(['first-chunk', 'second', 'third'])

    const failing = new pageStream.Writable({ highWaterMark: 4, write (_chunk, _encoding, callback) { setTimeout(() => { callback(new Error('gone')) }, 5) } })
    failing.write('first-chunk')
    await expect(pageStream.Writable.toWeb(failing).getWriter().write(bytes('second'))).rejects.toThrow('gone')
  })
})
