// `stream/consumers` is Node 24.11.1's own `lib/stream/consumers.js`, so each answer and each error is held to Node's
// with the same source given to both: a Readable of the page's `stream`, an async generator, a Web ReadableStream, an
// array, chunks that are bytes, strings, views of other widths, and a multi-byte character cut between two chunks.

import nodeConsumers from 'node:stream/consumers'
import { Readable as NodeReadable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { Buffer as ShimBuffer } from '../buffer.js'
import consumers, * as consumersNamespace from '../stream-consumers.js'
import { pageStream } from '../../tests/support/page-stream.js'

/** The five consumers as they run: a sync iterable is read as an async one, which Node's own typings leave out. */
interface Consumers {
  text: (stream: unknown) => Promise<string>
  json: (stream: unknown) => Promise<unknown>
  blob: (stream: unknown) => Promise<Blob>
  arrayBuffer: (stream: unknown) => Promise<ArrayBuffer>
  buffer: (stream: unknown) => Promise<Uint8Array>
}
const own = consumers as unknown as Consumers
const theirs = nodeConsumers as unknown as Consumers
const bytes = (...values: number[]): Uint8Array => new Uint8Array(values)
const encoder = new TextEncoder()

/** The same chunks as each kind of source, so one list is read through all of them. A Node Readable stands in for Node's side. */
function sources (chunks: unknown[]): Array<[string, () => unknown, () => unknown]> {
  const generator = async function * (): AsyncGenerator<unknown> { yield * chunks }
  const web = (): ReadableStream => new ReadableStream({ start (controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close() } })
  return [
    ['an array', () => chunks, () => chunks],
    ['an async generator', generator, generator],
    ['a Web ReadableStream', web, web],
    ['a Readable', () => pageStream.Readable.from(chunks, { objectMode: true }), () => NodeReadable.from(chunks, { objectMode: true })]
  ]
}

/** What a consumer answers, in a form that compares: a thrown error as its class, code and message. */
async function settle (promise: Promise<unknown>): Promise<unknown> {
  try {
    const value = await promise
    if (value instanceof Blob) return { blob: await value.text(), size: value.size, type: value.type }
    if (value instanceof ArrayBuffer) return { arrayBuffer: [...new Uint8Array(value)] }
    if (value instanceof Uint8Array) return { bytes: [...value], buffer: value.constructor.name }
    return { value }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { thrown: name, code, message }
  }
}

describe('stream/consumers is the module Node has', () => {
  it('lists the five consumers, as named exports and on the default object', () => {
    expect(Object.keys(consumers)).toEqual(Object.keys(nodeConsumers))
    expect(Object.keys(consumersNamespace).filter((name) => name !== 'default').sort()).toEqual(['arrayBuffer', 'blob', 'buffer', 'json', 'text'])
    for (const name of Object.keys(theirs) as Array<keyof Consumers>) {
      expect([name, own[name].length, own[name].name]).toEqual([name, theirs[name].length, theirs[name].name])
      expect([name, Object.prototype.toString.call(own[name])]).toEqual([name, '[object AsyncFunction]'])
    }
  })
})

describe('stream/consumers reads every kind of source as Node does', () => {
  const cases: Array<[string, unknown[]]> = [
    ['bytes', [encoder.encode('héllo, '), encoder.encode('wörld')]],
    ['strings', ['a', 'bc', '']],
    ['bytes and strings mixed', ['a', bytes(0x62), 'c']],
    ['no chunk at all', []],
    ['a byte order mark', [bytes(0xEF, 0xBB, 0xBF, 0x61)]],
    ['a character cut between two chunks', [bytes(0xE2, 0x82), bytes(0xAC)]],
    ['a character cut at the end', [bytes(0xE2, 0x82)]],
    ['a view of another width', [new Uint16Array([0x6968])]],
    ['an ArrayBuffer and a DataView', [bytes(104, 105).buffer, new DataView(bytes(104, 105).buffer)]],
    ['JSON split across chunks', ['{"a":', '[1,2', ',3]}']]
  ]

  for (const kind of ['text', 'arrayBuffer', 'buffer', 'blob'] as const) {
    it.each(cases)(`${kind} of %s`, async (_name, chunks) => {
      for (const [source, mine, other] of sources(chunks)) {
        const [a, b] = await Promise.all([settle(own[kind](mine())), settle(theirs[kind](other()))])
        expect([source, a]).toEqual([source, b])
      }
    })
  }

  it('json parses the text, and a text that is no JSON rejects with the SyntaxError Node rejects with', async () => {
    for (const chunks of [['{"a":', '[1,2', ',3]}'], ['{"a":'], [], ['nope'], ['﻿{}']] as unknown[][]) {
      for (const [source, mine, other] of sources(chunks)) {
        const [a, b] = await Promise.all([settle(own.json(mine())), settle(theirs.json(other()))])
        expect([source, a]).toEqual([source, b])
      }
    }
    expect(await own.json(['{"a":', '[1,2', ',3]}'])).toEqual({ a: [1, 2, 3] })
  })

  it('joins a character cut between chunks, and turns one cut at the end into U+FFFD', async () => {
    expect(await own.text([bytes(0xE2, 0x82), bytes(0xAC)])).toBe('€')
    expect(await own.text([bytes(0xE2, 0x82)])).toBe('�')
    expect((await own.text([bytes(0xEF, 0xBB, 0xBF, 0x61)])).length).toBe(1)
  })
})

describe('stream/consumers answers with the types Node answers with', () => {
  it('buffer is a Buffer, arrayBuffer an ArrayBuffer, blob a Blob with no type', async () => {
    const whole = await own.buffer(['ab', 'c'])
    expect([whole instanceof ShimBuffer, [...whole]]).toEqual([true, [97, 98, 99]])
    expect((await own.arrayBuffer([bytes(1, 2)])).constructor.name).toBe('ArrayBuffer')
    const blob = await own.blob([bytes(1, 2), 'x'])
    expect([blob.constructor.name, blob.size, blob.type]).toEqual(['Blob', 3, ''])
  })

  it('blob takes a chunk that is no bytes the way Blob takes it, as Node does', async () => {
    for (const chunk of [5, null, {}]) {
      expect(await settle(own.blob([chunk]))).toEqual(await settle(theirs.blob([chunk])))
    }
  })
})

describe('stream/consumers refuses what Node refuses', () => {
  it('text rejects a chunk that is no string and no bytes with ERR_INVALID_ARG_TYPE, naming no value', async () => {
    for (const chunk of [5, null, {}, true, Symbol.for('x')]) {
      const [a, b] = await Promise.all([settle(own.text([chunk])), settle(theirs.text([chunk]))])
      expect(a).toEqual(b)
      expect(a).toEqual({ thrown: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "input" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.' })
    }
  })

  it('every consumer rejects, and never throws, for a source that cannot be iterated', async () => {
    for (const kind of Object.keys(theirs) as Array<keyof Consumers>) {
      for (const source of [undefined, null, {}, 5]) {
        const call = async (module: Consumers): Promise<unknown> => await settle(module[kind](source))
        const [a, b] = await Promise.all([call(own), call(theirs)])
        expect([kind, source, (a as { thrown: string }).thrown]).toEqual([kind, source, (b as { thrown: string }).thrown])
      }
    }
  })
})
