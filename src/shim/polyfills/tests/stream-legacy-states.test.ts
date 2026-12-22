// `_stream_readable`'s `ReadableState` and `_fromList` and `_stream_writable`'s `WritableState`: the classes of the
// page's `stream`, each case run on the shim and on Node 24.11.1.

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import * as shimReadable from '../legacy/stream-readable.js'
import * as shimWritable from '../legacy/stream-writable.js'

const require = createRequire(import.meta.url)

/* eslint-disable @typescript-eslint/no-explicit-any */
type Side = [readable: any, ReadableState: any, fromList: any, writable: any, WritableState: any]
const node = (): Side => {
  const readable = require('node:_stream_readable')
  const writable = require('node:_stream_writable')
  return [readable, readable.ReadableState, readable._fromList, writable, writable.WritableState]
}
const shim = (): Side => {
  const readable = shimReadable as any
  const writable = shimWritable as any
  return [readable.default, readable.ReadableState, readable._fromList, writable.default, writable.WritableState]
}

/** The fields a state has that a program reads off `_readableState` or `_writableState`. */
const fields = (state: any, names: string[]): unknown[] => names.map((name) => {
  const value = state[name]
  return [name, name in state, typeof value === 'object' && value !== null ? 'object' : value]
})

const READABLE = ['highWaterMark', 'objectMode', 'length', 'flowing', 'ended', 'endEmitted', 'reading', 'sync', 'needReadable', 'destroyed', 'errored', 'closed', 'emitClose', 'autoDestroy', 'defaultEncoding', 'encoding', 'decoder', 'pipes', 'constructed', 'buffer']
const WRITABLE = ['highWaterMark', 'objectMode', 'length', 'corked', 'ended', 'finished', 'destroyed', 'needDrain', 'ending', 'decodeStrings', 'defaultEncoding', 'writing', 'pendingcb', 'errorEmitted', 'emitClose', 'autoDestroy', 'errored', 'closed']

function measure ([Readable, ReadableState, fromList, Writable, WritableState]: Side): unknown[] {
  const source = new Readable({ read () {} })
  source.push('abc')
  source.push('de')
  const objects = new Readable({ objectMode: true, read () {} })
  objects.push(1)
  const writableState = new WritableState({ highWaterMark: 9, objectMode: true }, new Writable(), false)
  return [
    ReadableState.name, ReadableState.length, typeof fromList, fromList.length,
    source._readableState instanceof ReadableState,
    String(fromList(3, source._readableState)), fromList(0, objects._readableState),
    fields(new ReadableState({ highWaterMark: 7, encoding: 'utf8' }, new Readable(), false), READABLE),
    fields(writableState, WRITABLE),
    writableState.getBuffer()
  ]
}

describe('the legacy stream states', () => {
  it('are read and built as Node\'s are', () => {
    expect(measure(shim())).toEqual(measure(node()))
  })
})
