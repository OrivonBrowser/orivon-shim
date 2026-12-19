// markAsUncloneable, markAsUntransferable and isMarkedAsUntransferable, each case run on the shim's ports and
// BroadcastChannel and on Node's own beside them: the same marks refuse the same posts with the same error, and what
// Node's engine clones whatever the mark says (an array, a typed array, a Map) clones here too.

import * as nodeWorkerThreads from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { receiveMessageOnPort as receiveFromShimPort } from '../../worker/node-port.js'
import { BroadcastChannel, MessageChannel, isMarkedAsUntransferable, markAsUncloneable, markAsUntransferable } from '../worker-threads.js'

// Node's declarations take an object; the marks take any value and ignore what is not one.
const nodeMarkAsUncloneable = nodeWorkerThreads.markAsUncloneable as (value: unknown) => void
const nodeMarkAsUntransferable = nodeWorkerThreads.markAsUntransferable as (value: unknown) => void
const nodeIsMarkedAsUntransferable = nodeWorkerThreads.isMarkedAsUntransferable as (value: unknown) => boolean

type Outcome = 'posted' | { name: string, code: number | undefined, message: string }

function outcome (post: () => void): Outcome {
  try { post() } catch (error) { const { name, code, message } = error as { name: string, code?: number, message: string }; return { name, code, message } }
  return 'posted'
}

class Thing { value = 1 }

/** Each case builds its value and marks what it means to mark, with the `mark` of the module under test. */
const UNCLONEABLE_CASES: Array<[string, (mark: (object: unknown) => void) => unknown]> = [
  ['a plain object', (mark) => { const o = {}; mark(o); return o }],
  ['an array holding one', (mark) => { const o = {}; mark(o); return [o] }],
  ['an object whose property is one', (mark) => { const o = {}; mark(o); return { property: o } }],
  ['one nested three levels down', (mark) => { const o = {}; mark(o); return { a: { b: [{ c: o }] } } }],
  ['a class instance', (mark) => { const o = new Thing(); mark(o); return o }],
  ['an Error', (mark) => { const o = new Error('x'); mark(o); return o }],
  ['an object with no prototype', (mark) => { const o = Object.create(null) as object; mark(o); return o }],
  ['a frozen object', (mark) => { const o = Object.freeze({}); mark(o); return o }],
  ['a Map holding one', (mark) => { const o = {}; mark(o); return new Map([[1, o]]) }],
  ['a Map keyed by one', (mark) => { const o = {}; mark(o); return new Map([[o, 1]]) }],
  ['a Set holding one', (mark) => { const o = {}; mark(o); return new Set([o]) }],
  ['an object that holds one twice', (mark) => { const o = {}; mark(o); return { a: o, b: o } }],
  ['an unmarked object', () => ({ ok: 1 })],
  ['an object whose prototype is marked', (mark) => { const p = {}; mark(p); return Object.create(p) as object }],
  ['a marked array', (mark) => { const o: unknown[] = []; mark(o); return o }],
  ['a marked typed array', (mark) => { const o = new Uint8Array(4); mark(o); return o }],
  ['a marked DataView', (mark) => { const o = new DataView(new ArrayBuffer(2)); mark(o); return o }],
  ['a marked Date', (mark) => { const o = new Date(0); mark(o); return o }],
  ['a marked RegExp', (mark) => { const o = /x/; mark(o); return o }],
  ['a marked Map', (mark) => { const o = new Map(); mark(o); return o }],
  ['a marked Set', (mark) => { const o = new Set(); mark(o); return o }],
  ['a marked Number object', (mark) => { const o = new Number(1); mark(o); return o }],
  ['a marked ArrayBuffer', (mark) => { const o = new ArrayBuffer(8); mark(o); return o }],
  ['a marked SharedArrayBuffer', (mark) => { const o = new SharedArrayBuffer(8); mark(o); return o }],
  ['a number', () => 1],
  ['null', () => null]
]

describe('markAsUncloneable', () => {
  it('returns nothing, and leaves anything that is not an object alone', () => {
    for (const value of [{}, 1, null, undefined, 'text', Symbol('s'), () => {}]) expect(markAsUncloneable(value)).toBeUndefined()
    expect(markAsUncloneable.length).toBe(nodeWorkerThreads.markAsUncloneable.length)
  })

  for (const [label, make] of UNCLONEABLE_CASES) {
    it(`refuses a post of ${label} as Node does, or posts it where Node does`, () => {
      const shim = new MessageChannel()
      const node = new nodeWorkerThreads.MessageChannel()
      const expected = outcome(() => { node.port1.postMessage(make(nodeMarkAsUncloneable)) })
      const actual = outcome(() => { shim.port1.postMessage(make(markAsUncloneable)) })
      expect(actual).toEqual(expected)
      // A refused post queued nothing; a clean one queued exactly one message.
      expect(receiveFromShimPort(shim.port2) === undefined).toBe(expected !== 'posted')
      node.port1.close()
    })
  }

  it('says what Node says: a DataCloneError, code 25, "Cannot clone object of unsupported type."', () => {
    const marked = {}
    markAsUncloneable(marked)
    expect(outcome(() => { new MessageChannel().port1.postMessage(marked) })).toEqual({ name: 'DataCloneError', code: 25, message: 'Cannot clone object of unsupported type.' })
  })

  it('refuses before the other end can see anything, whether or not the port has left this realm', async () => {
    const marked = {}
    markAsUncloneable(marked)
    const { port1, port2 } = new MessageChannel()
    port2.rawPort()
    const seen: unknown[] = []
    port1.rawPort()
    port2.on('message', (value: unknown) => seen.push(value))
    expect(() => { port1.postMessage({ marked }) }).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
    port1.postMessage('after')
    for (let turn = 0; turn < 400 && seen.length === 0; turn++) await new Promise((resolve) => setTimeout(resolve, 5))
    expect(seen).toEqual(['after'])
    port1.close()
  })

  it('makes the exported BroadcastChannel refuse, and posts anything else through the platform\'s own', async () => {
    const marked = {}
    markAsUncloneable(marked)
    const sender = new BroadcastChannel('workers-c-marks')
    const receiver = new globalThis.BroadcastChannel('workers-c-marks')
    expect(sender).toBeInstanceOf(globalThis.BroadcastChannel)
    expect(() => { sender.postMessage({ marked }) }).toThrow(expect.objectContaining({ name: 'DataCloneError', code: 25 }))
    const heard = new Promise((resolve) => { receiver.onmessage = (event) => { resolve(event.data) } })
    sender.postMessage({ fine: 1 })
    expect(await heard).toEqual({ fine: 1 })
    sender.close(); receiver.close()
  })
})

describe('markAsUntransferable', () => {
  it('records objects and functions, and ignores any other value, as Node does', () => {
    for (const value of [1, 'text', null, undefined, Symbol('s'), 1n]) {
      expect(markAsUntransferable(value)).toBeUndefined()
      expect(isMarkedAsUntransferable(value)).toBe(false)
      expect(nodeIsMarkedAsUntransferable(value)).toBe(false)
    }
    const plain = {}
    markAsUntransferable(plain)
    expect(isMarkedAsUntransferable(plain)).toBe(true)
    expect(isMarkedAsUntransferable(() => {})).toBe(false)
  })

  it('marks one object and no other: a view of a marked buffer is not marked, nor is the buffer of a marked view', () => {
    const buffer = new ArrayBuffer(8)
    const viewOfMarked = new Uint8Array(buffer)
    markAsUntransferable(buffer)
    const markedView = new Uint8Array(8)
    markAsUntransferable(markedView)
    expect([isMarkedAsUntransferable(buffer), isMarkedAsUntransferable(viewOfMarked), isMarkedAsUntransferable(markedView), isMarkedAsUntransferable(markedView.buffer)])
      .toEqual([true, false, true, false])
  })

  it('refuses a post that names a marked object in its transfer list, as Node does, and transfers nothing', () => {
    const cases: Array<[string, (mark: (object: unknown) => void) => { value: unknown, transfer: ArrayBuffer[] }]> = [
      ['a marked buffer', (mark) => { const b = new ArrayBuffer(8); mark(b); return { value: b, transfer: [b] } }],
      ['a view of a marked buffer, with that buffer', (mark) => { const b = new ArrayBuffer(8); mark(b); return { value: new Uint8Array(b), transfer: [b] } }],
      ['a marked view, with its unmarked buffer', (mark) => { const b = new ArrayBuffer(8); const v = new Uint8Array(b); mark(v); return { value: v, transfer: [b] } }],
      ['an unmarked buffer', () => { const b = new ArrayBuffer(8); return { value: b, transfer: [b] } }]
    ]
    for (const [, make] of cases) {
      const shim = new MessageChannel()
      const node = new nodeWorkerThreads.MessageChannel()
      const forNode = make(nodeMarkAsUntransferable)
      const forShim = make(markAsUntransferable)
      const expected = outcome(() => { node.port1.postMessage(forNode.value, forNode.transfer) })
      const actual = outcome(() => { shim.port1.postMessage(forShim.value, forShim.transfer) })
      expect(actual).toEqual(expected)
      expect(forShim.transfer[0]!.byteLength).toBe(forNode.transfer[0]!.byteLength)
      expect(receiveFromShimPort(shim.port2) === undefined).toBe(expected !== 'posted')
      node.port1.close()
    }
  })

  it('says what Node says: a DataCloneError, code 25, "Cannot transfer object of unsupported type."', () => {
    const buffer = new ArrayBuffer(8)
    markAsUntransferable(buffer)
    expect(outcome(() => { new MessageChannel().port1.postMessage(buffer, [buffer]) })).toEqual({ name: 'DataCloneError', code: 25, message: 'Cannot transfer object of unsupported type.' })
    expect(buffer.byteLength).toBe(8)
  })

  it('still clones a marked buffer sent without a transfer list', () => {
    const buffer = new ArrayBuffer(8)
    markAsUntransferable(buffer)
    const { port1, port2 } = new MessageChannel()
    port1.postMessage(buffer)
    const received = receiveFromShimPort(port2) as { message: ArrayBuffer }
    expect(received.message.byteLength).toBe(8)
    expect(isMarkedAsUntransferable(received.message)).toBe(false)
  })
})
