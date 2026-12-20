// The page's `stream` (polyfills/stream.ts) is readable-stream 4, which is Node 18's streams, with what Node 24.11.1 has
// beyond them added. Each case builds the same thing under node:stream and under the page's and compares what it did.
// What stays different is listed in the last case, which fails when a listed difference goes away.

import nodeStream from 'node:stream'
import { beforeAll, describe, expect, it } from 'vitest'
import { hostStreamsAsLinux } from '../../tests/support/linux-stream-defaults.js'
import { pageStream, type StreamModule } from '../../tests/support/page-stream.js'

type Kit = StreamModule
const kits: Array<[string, Kit]> = [['node', nodeStream as Kit], ['page', pageStream]]
beforeAll(hostStreamsAsLinux)
const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** The same scenario under both; the page's answer must equal Node's. */
async function same (scenario: (kit: Kit) => Promise<unknown> | unknown): Promise<void> {
  const answers: unknown[] = []
  for (const [, kit] of kits) answers.push(await scenario(kit))
  expect(answers[1]).toEqual(answers[0])
}

function kind (target: object, key: string | symbol): string {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  if (descriptor === undefined) return 'absent'
  const form = 'value' in descriptor ? (typeof descriptor.value === 'function' ? `function/${descriptor.value.length}` : typeof descriptor.value) : `accessor/${descriptor.get !== undefined ? 'get' : ''}${descriptor.set !== undefined ? 'set' : ''}`
  return `${form}/${descriptor.enumerable === true ? 'enumerable' : 'hidden'}`
}

function shape (target: object): Record<string, string> {
  const result: Record<string, string> = {}
  for (const key of Reflect.ownKeys(target)) result[String(key)] = kind(target, key)
  return result
}

describe('the surface of the page\'s stream', () => {
  it('has the keys of Node\'s module', () => {
    expect(Object.keys(pageStream).sort()).toEqual(Object.keys(nodeStream).sort())
    expect(Object.keys(pageStream.promises).sort()).toEqual(Object.keys(nodeStream.promises).sort())
  })

  for (const name of ['Readable', 'Writable', 'Duplex', 'Transform', 'PassThrough'] as const) {
    it(`gives ${name} the statics and prototype members of Node's`, () => {
      expect(shape(pageStream[name])).toEqual(shape(nodeStream[name]))
      expect(shape(pageStream[name].prototype)).toEqual(shape(nodeStream[name].prototype))
    })
  }

  it('is one object: the default, the classes and Stream agree', () => {
    expect(pageStream.Stream).toBe(pageStream)
    expect(Object.getPrototypeOf(pageStream.Readable.prototype)).toBe(pageStream.Stream.prototype)
    expect(pageStream.promises.pipeline).toBeTypeOf('function')
  })

  it('answers the default buffer sizes of Node\'s', async () => {
    await same((kit) => [kit.getDefaultHighWaterMark(false), kit.getDefaultHighWaterMark(true), new kit.Readable().readableHighWaterMark, new kit.Writable().writableHighWaterMark, new kit.Duplex().readableHighWaterMark])
  })

  it('sets a default size as Node\'s does, and refuses a bad one by the same error', async () => {
    await same((kit) => {
      const before = kit.getDefaultHighWaterMark(false)
      kit.setDefaultHighWaterMark(false, 1234)
      const during = new kit.Readable().readableHighWaterMark
      kit.setDefaultHighWaterMark(false, before)
      const refused = [-1, 1.5, 'x'].map((value) => { try { kit.setDefaultHighWaterMark(false, value as number); return 'accepted' } catch (error) { return [(error as Error).name, (error as { code?: string }).code, (error as Error).message] } })
      return [before, during, refused]
    })
  })
})

describe('the helpers of the module', () => {
  it('_isArrayBufferView, _isUint8Array and _uint8ArrayToBuffer answer as Node\'s', async () => {
    await same((kit) => {
      const k = kit as unknown as { _isArrayBufferView: (v: unknown) => boolean, _isUint8Array: (v: unknown) => boolean, _uint8ArrayToBuffer: (v: Uint8Array) => Uint8Array }
      const view = new Uint8Array([1, 2, 3, 4]).subarray(1, 3)
      const bytes = k._uint8ArrayToBuffer(view)
      return [
        [new Uint8Array(1), new DataView(new ArrayBuffer(1)), new ArrayBuffer(1), [], 'x', null].map((value) => [k._isArrayBufferView(value), k._isUint8Array(value)]),
        [bytes.byteLength, bytes.byteOffset, Array.from(bytes), bytes.buffer === view.buffer, bytes.constructor.name === 'Buffer']
      ]
    })
  })

  it('isReadable, isWritable, isDestroyed, isDisturbed and isErrored read a stream as Node\'s do', async () => {
    await same(async (kit) => {
      const readable = kit.Readable.from(['a', 'b'])
      const writable = new kit.Writable({ write (_chunk, _encoding, done) { done() } })
      const before = [kit.isReadable(readable), kit.isWritable(writable), kit.isDestroyed(readable), kit.isDisturbed(readable), kit.isErrored(readable)]
      readable.read()
      const disturbed = kit.isDisturbed(readable)
      const failing = new kit.Readable({ read () {} })
      failing.on('error', () => {})
      failing.destroy(new Error('x'))
      writable.end()
      await sleep(10)
      return [before, disturbed, kit.isErrored(failing), kit.isDestroyed(failing), kit.isReadable(failing), kit.isWritable(writable), kit.isReadable({} as never), kit.isWritable(null as never)]
    })
  })
})

describe('duplexPair', () => {
  it('is Node\'s function: its name, its length, two sides', () => {
    expect([pageStream.duplexPair.name, pageStream.duplexPair.length]).toEqual([nodeStream.duplexPair.name, nodeStream.duplexPair.length])
  })

  it('carries what one side writes to the other\'s readable side, in both directions, and ends with it', async () => {
    await same(async (kit) => {
      const [a, b] = kit.duplexPair()
      const log: string[] = []
      b.on('data', (chunk: Buffer) => log.push(`b<${String(chunk)}`))
      a.on('data', (chunk: Buffer) => log.push(`a<${String(chunk)}`))
      b.on('end', () => log.push('b end'))
      a.on('end', () => log.push('a end'))
      a.write('one')
      b.write('two')
      a.write('')
      await sleep(10)
      a.end('last')
      await sleep(10)
      b.end()
      await sleep(10)
      return [log, a.writableFinished, b.writableFinished, a.readableEnded, b.readableEnded, a.constructor.name]
    })
  })

  it('takes the options of a Duplex, and a write completes only when the other side reads it', async () => {
    await same(async (kit) => {
      const [a, b] = kit.duplexPair({ objectMode: true })
      const order: string[] = []
      a.write({ n: 1 }, () => order.push('written'))
      await sleep(5)
      order.push(`pending, buffered ${b.readableLength}`)
      order.push(JSON.stringify(b.read()))
      await sleep(5)
      return [order, a.readableObjectMode, b.writableObjectMode]
    })
  })
})

describe('Writable and Readable disposal', () => {
  it('Symbol.asyncDispose is an async function on both, as Node\'s', () => {
    for (const [, kit] of kits) {
      for (const Class of [kit.Readable, kit.Writable]) {
        const method = (Class.prototype as unknown as Record<symbol, unknown>)[Symbol.asyncDispose]
        expect((method as { constructor: { name: string } }).constructor.name).toBe('AsyncFunction')
      }
    }
  })

  it('destroys an unfinished stream with an AbortError, resolves, and resolves with undefined', async () => {
    await same(async (kit) => {
      const readable = new kit.Readable({ read () {} })
      const writable = new kit.Writable({ write (_chunk, _encoding, done) { done() } })
      const outcomes = [await (readable as never as AsyncDisposable)[Symbol.asyncDispose](), await (writable as never as AsyncDisposable)[Symbol.asyncDispose]()]
      return [outcomes, readable.destroyed, writable.destroyed, (readable as { errored?: Error | null }).errored?.name, (writable as { errored?: Error | null }).errored?.name]
    })
  })

  it('rejects with the stream\'s own error', async () => {
    await same(async (kit) => {
      const readable = new kit.Readable({ read () {} })
      readable.on('error', () => {})
      const failure = new Error('own')
      readable.destroy(failure)
      const settled = await (readable as never as AsyncDisposable)[Symbol.asyncDispose]().then(() => 'resolved', (error: Error) => error.message)
      return settled
    })
  })

  it('leaves a finished stream alone', async () => {
    await same(async (kit) => {
      const readable = kit.Readable.from(['a'])
      readable.resume()
      await new Promise((resolve) => readable.once('end', resolve))
      await sleep(5)
      return [await (readable as never as AsyncDisposable)[Symbol.asyncDispose](), readable.destroyed]
    })
  })
})

describe('Duplex#destroy', () => {
  it('is the destroy of Writable, so buffered writes are refused as in Node', async () => {
    await same(async (kit) => {
      const duplex = new kit.Duplex({ read () {}, write (_chunk, _encoding, done) { setTimeout(done, 20) } })
      duplex.on('error', () => {})
      const log: Array<string | null | undefined> = []
      duplex.write('a', (error) => log.push(error?.message))
      duplex.write('b', (error) => log.push(error?.message))
      duplex.destroy()
      await sleep(40)
      return log
    })
  })
})
