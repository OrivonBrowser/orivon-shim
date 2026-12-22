// What a stream says of a chunk it cannot take, and which chunks it takes, held against Node 24.11.1: the page's `stream` is
// readable-stream 4, whose checks are Node 18's (a string, a Buffer or a Uint8Array) and whose message names those three,
// where Node 24 takes any view of an ArrayBuffer (a TypedArray or a DataView) and says so. Each case runs the same thing under
// node:stream and under the page's and compares what came out: the error's class, code and message, whether it was thrown or
// emitted, and the bytes that reached the stream.

import nodeStream from 'node:stream'
import { describe, expect, it } from 'vitest'
import { pageStream, type StreamModule } from '../../tests/support/page-stream.js'

type Kit = StreamModule
const kits: Array<[string, Kit]> = [['node', nodeStream as Kit], ['page', pageStream]]

/** The same scenario under both; the page's answer must equal Node's. */
async function same (scenario: (kit: Kit) => Promise<unknown> | unknown): Promise<unknown> {
  const answers: unknown[] = []
  for (const [, kit] of kits) answers.push(await scenario(kit))
  expect(answers[1]).toEqual(answers[0])
  return answers[0]
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 5)) }

const describeError = (error: unknown): unknown => {
  const e = error as Error & { code?: string }
  return [e.constructor.name, e.name, e.code, e.message, String(e.stack).split('\n')[0]]
}

/** A call's outcome: what it returned, or the error it threw. */
const outcome = (call: () => unknown): unknown => { try { return ['returned', call()] } catch (error) { return ['threw', describeError(error)] } }

/** Every kind of value a chunk can wrongly be, each named by what Node writes after `Received`. */
const REFUSED: Array<[string, () => unknown]> = [
  ['a number', () => 5], ['a boolean', () => true], ['a bigint', () => 5n], ['a symbol', () => Symbol('s')],
  ['a function', () => () => {}], ['a named function', () => function named () {}], ['an array', () => [1, 2]], ['an object', () => ({ a: 1 })],
  ['a Date', () => new Date(0)], ['an ArrayBuffer', () => new ArrayBuffer(2)], ['undefined', () => undefined],
  ['a long string-like object', () => ({ toString: () => 'x'.repeat(100) })]
]

/** Views of an ArrayBuffer that Node 24 takes and writes as Buffers over the same memory. */
const VIEWS: Array<[string, () => ArrayBufferView]> = [
  ['a Uint16Array', () => new Uint16Array([1, 2])], ['a DataView', () => new DataView(new ArrayBuffer(4))], ['a Float32Array', () => new Float32Array([1.5])],
  ['a BigInt64Array', () => new BigInt64Array(1)], ['a Uint8Array', () => new Uint8Array([7, 8])], ['an offset Int16Array', () => new Int16Array(new ArrayBuffer(8), 2, 2)]
]

describe('Writable#write and #end refuse a chunk by Node 24\'s words', () => {
  for (const [kind, make] of REFUSED) {
    it(`write(${kind})`, async () => {
      await same((kit) => outcome(() => new kit.Writable({ write (_c, _e, done) { done() } }).write(make() as never)))
    })
    it(`end(${kind})`, async () => {
      await same((kit) => outcome(() => { const w = new kit.Writable({ write (_c, _e, done) { done() } }); w.on('error', () => {}); return [w.end(make() as never) === w, w.writableEnded] }))
    })
  }

  it('says what Node says: the three kinds, the received value and no other wording', async () => {
    const [, error] = await same((kit) => outcome(() => new kit.Writable().write(5 as never))) as [string, [string, string, string, string]]
    expect(error[3]).toBe('The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received type number (5)')
  })

  it('keeps null a different error (the package\'s own class, whose constructor is called NodeError), and a stream in object mode takes anything', async () => {
    await same((kit) => { try { new kit.Writable({ write (_c, _e, done) { done() } }).write(null as never); return 'returned' } catch (error) { return [(error as Error).name, (error as { code?: string }).code, (error as Error).message] } })
    await same((kit) => {
      const seen: unknown[] = []
      const w = new kit.Writable({ objectMode: true, write (chunk, _e, done) { seen.push(chunk); done() } })
      for (const [, make] of REFUSED) w.write(make() as never)
      return seen.length
    })
  })

  it('does not refuse an end with no chunk, and a write with a callback only reports the refusal by the throw', async () => {
    await same((kit) => { const w = new kit.Writable({ write (_c, _e, done) { done() } }); w.end(); return w.writableEnded })
    await same(async (kit) => {
      const calls: unknown[] = []
      const result = outcome(() => new kit.Writable().write(5 as never, (error?: unknown) => { calls.push(error) }))
      await settle()
      return [result, calls.length]
    })
  })
})

describe('Writable#write takes the views of an ArrayBuffer that Node 24 takes', () => {
  for (const [kind, make] of VIEWS) {
    it(`write(${kind}) reaches the stream as a Buffer over the same bytes`, async () => {
      await same((kit) => {
        const seen: unknown[] = []
        const w = new kit.Writable({ write (chunk: Uint8Array, encoding, done) { seen.push([chunk.constructor.name, Array.from(chunk), encoding, chunk.byteOffset]); done() } })
        return [w.write(make() as never), seen]
      })
    })
  }

  it('shares the view\'s memory, and counts its bytes in writableLength', async () => {
    await same((kit) => {
      const view = new Uint16Array([1, 2, 3])
      let held: Uint8Array | undefined
      const w = new kit.Writable({ write (chunk: Uint8Array, _e, done) { held = chunk; done() } })
      w.cork()
      w.write(view as never)
      const length = w.writableLength
      w.uncork()
      view[0] = 9
      return [length, held?.buffer === view.buffer, Array.from(held ?? [])]
    })
  })

  it('takes them through end, and in every writable class', async () => {
    for (const name of ['Duplex', 'Transform', 'PassThrough'] as const) {
      await same(async (kit) => {
        const seen: unknown[] = []
        const stream = name === 'Duplex'
          ? new kit.Duplex({ read () {}, write (chunk: Uint8Array, _e, done) { seen.push(Array.from(chunk)); done() } })
          : name === 'Transform'
            ? new kit.Transform({ transform (chunk: Uint8Array, _e, done) { seen.push(Array.from(chunk)); done() } })
            : new kit.PassThrough()
        if (name === 'PassThrough') stream.on('data', (chunk: Uint8Array) => seen.push(Array.from(chunk)))
        stream.write(new Uint16Array([1, 2]) as never)
        stream.end(new DataView(new ArrayBuffer(2)) as never)
        await settle()
        return [name, seen]
      })
    }
  })
})

describe('Duplex, Transform and PassThrough refuse a chunk as Node 24 does', () => {
  for (const name of ['Duplex', 'Transform', 'PassThrough'] as const) {
    it(`${name}#write(5) and #end(5)`, async () => {
      await same((kit) => {
        const make = (): InstanceType<typeof kit.Duplex> => name === 'Duplex'
          ? new kit.Duplex({ read () {}, write (_c, _e, done) { done() } })
          : name === 'Transform' ? new kit.Transform({ transform (_c, _e, done) { done() } }) : new kit.PassThrough()
        return [outcome(() => make().write(5 as never)), outcome(() => { const s = make(); s.on('error', () => {}); return s.end(5 as never) })]
      })
    })
  }
})

describe('Readable#push and #unshift report a refused chunk by Node 24\'s words, as an error event', () => {
  for (const method of ['push', 'unshift'] as const) {
    for (const [kind, make] of REFUSED) {
      it(`${method}(${kind})`, async () => {
        await same(async (kit) => {
          const r = new kit.Readable({ read () {} })
          const events: unknown[] = []
          r.on('error', (error) => events.push(describeError(error)))
          const returned = outcome(() => r[method](make() as never))
          await settle()
          return [returned, events, r.destroyed, r.errored === null ? null : describeError(r.errored)]
        })
      })
    }
  }

  it('takes the views Node takes, as Buffers', async () => {
    for (const method of ['push', 'unshift'] as const) {
      await same(async (kit) => {
        const seen: unknown[] = []
        const r = new kit.Readable({ read () {} })
        r.on('error', (error) => seen.push(describeError(error)))
        r.on('data', (chunk: Uint8Array) => seen.push([chunk.constructor.name, Array.from(chunk)]))
        for (const [, make] of VIEWS) r[method](make() as never)
        await settle()
        return [method, seen]
      })
    }
  })

  it('refuses in Duplex, Transform and PassThrough alike', async () => {
    await same(async (kit) => {
      const seen: unknown[] = []
      for (const stream of [new kit.Duplex({ read () {}, write (_c, _e, done) { done() } }), new kit.Transform({ transform (_c, _e, done) { done() } }), new kit.PassThrough()]) {
        stream.on('error', (error) => seen.push(describeError(error)))
        stream.push(5 as never)
      }
      await settle()
      return seen
    })
  })

  it('leaves null, undefined and the empty string as Node does, and takes anything in object mode', async () => {
    await same(async (kit) => {
      const r = new kit.Readable({ read () {} })
      const seen: unknown[] = []
      r.on('error', (error) => seen.push(describeError(error)))
      const returned = [r.push('') , r.push(undefined as never), r.push(Buffer.alloc(0))]
      r.push(null)
      await settle()
      const o = new kit.Readable({ objectMode: true, read () {} })
      for (const [, make] of REFUSED) o.push(make() as never)
      return [returned, seen, o.readableLength]
    })
  })
})

describe('the function a stream method is', () => {
  it('keeps the length, the name and the descriptor of the package\'s, so a shape check still reads Node\'s', () => {
    for (const [owner, key] of [['Writable', 'write'], ['Writable', 'end'], ['Duplex', 'write'], ['Duplex', 'end'], ['Readable', 'push'], ['Readable', 'unshift']] as const) {
      const mine = Object.getOwnPropertyDescriptor(pageStream[owner].prototype, key)!
      const theirs = Object.getOwnPropertyDescriptor(nodeStream[owner].prototype, key)!
      expect([owner, key, (mine.value as Function).length, mine.enumerable, mine.writable, mine.configurable]).toEqual([owner, key, (theirs.value as Function).length, theirs.enumerable, theirs.writable, theirs.configurable])
    }
  })
})

describe('what the callback of a write, and of end, is called with', () => {
  /** What each callback of a scenario was called with, in the order they were called. */
  async function callbacks (kit: Kit, run: (record: (label: string) => (...args: unknown[]) => void) => void): Promise<unknown> {
    const calls: unknown[][] = []
    run((label) => (...args) => { calls.push([label, args.length, ...args.map((arg) => arg === null ? 'null' : arg === undefined ? 'undefined' : arg instanceof Error ? `${(arg as { code?: string }).code ?? arg.message}` : String(arg))]) })
    await settle()
    void kit
    return calls
  }

  it('is null for a write that went well, in each form of the call, on each writable class', async () => {
    for (const name of ['Writable', 'Duplex', 'Transform', 'PassThrough'] as const) {
      await same(async (kit) => {
        const stream = name === 'Writable'
          ? new kit.Writable({ write (_c, _e, done) { done() } })
          : name === 'Duplex'
            ? new kit.Duplex({ read () {}, write (_c, _e, done) { done() } })
            : name === 'Transform' ? new kit.Transform({ transform (_c, _e, done) { done() } }) : new kit.PassThrough()
        if (name === 'PassThrough' || name === 'Transform') (stream as unknown as { resume: () => void }).resume()
        return [name, await callbacks(kit, (record) => {
          stream.write('a', record('chunk and callback'))
          stream.write('b', 'utf8', record('with an encoding'))
          stream.write('', record('empty'))
          stream.write(new Uint8Array(2) as never, record('bytes'))
        })]
      })
    }
  })

  it('is null for the writes of a corked stream, and for a write answered by _writev', async () => {
    await same((kit) => callbacks(kit, (record) => {
      const w = new kit.Writable({ write (_c, _e, done) { done() }, writev (_chunks, done) { done() } })
      w.cork()
      w.write('a', record('first'))
      w.write('b', record('second'))
      w.uncork()
    }))
  })

  it('is the error, and only the error, when the write failed, the stream was destroyed, or it had ended', async () => {
    await same((kit) => callbacks(kit, (record) => {
      const failing = new kit.Writable({ write (_c, _e, done) { done(new Error('boom')) } })
      failing.on('error', () => {})
      failing.write('a', record('the write failed'))
      const ended = new kit.Writable({ write (_c, _e, done) { done() } })
      ended.on('error', () => {})
      ended.end()
      ended.write('b', record('after end'))
      const destroyed = new kit.Writable({ write (_c, _e, done) { done() } })
      destroyed.on('error', () => {})
      destroyed.destroy()
      destroyed.write('c', record('after destroy'))
    }))
  })

  it('is null for the callback of end, with a chunk or without, and the error for an end that came too late', async () => {
    await same((kit) => callbacks(kit, (record) => {
      const a = new kit.Writable({ write (_c, _e, done) { done() } })
      a.end(record('no chunk'))
      const b = new kit.Writable({ write (_c, _e, done) { done() } })
      b.end('x', record('a chunk'))
      const c = new kit.Writable({ write (_c, _e, done) { done() } })
      c.end('y', 'utf8', record('a chunk and an encoding'))
      const d = new kit.Writable({ write (_c, _e, done) { done() } })
      d.end()
      d.on('error', () => {})
      d.end(record('twice'))
    }))
  })

  it('hands a callback that is no function on as it was, so a write with none still works', async () => {
    await same((kit) => {
      const w = new kit.Writable({ write (_c, _e, done) { done() } })
      return [w.write('a', 'utf8', undefined), w.write('b', undefined as never, undefined), w.end('c', undefined as never, undefined) === w]
    })
  })
})
