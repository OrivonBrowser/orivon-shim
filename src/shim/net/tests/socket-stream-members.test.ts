// `net.Socket` is a stream of the page's `stream` (readable-stream 4 with Node 24's additions), so the members Node 24
// gave its streams are on it: the iterator helpers (`map`, `filter`, `toArray`, ...), the state accessors (`closed`,
// `errored`, `writableEnded`, ...) and `compose`. Each is read on a socket of the shim beside a socket of Node's, for its
// kind and, for an accessor, its value; the helpers are called.

import { Socket as NodeSocket } from 'node:net'
import { describe, expect, it } from 'vitest'
import { Socket } from '../socket.js'

const METHODS = ['map', 'filter', 'flatMap', 'drop', 'take', 'toArray', 'some', 'every', 'find', 'forEach', 'reduce', 'compose', 'iterator']
const ACCESSORS = [
  'closed', 'errored', 'readableAborted', 'readableDidRead', 'readableEncoding', 'readableEnded', 'readableObjectMode',
  'writableCorked', 'writableEnded', 'writableFinished', 'writableNeedDrain', 'writableObjectMode'
]
const NEWER_MEMBERS = [...METHODS, ...ACCESSORS]

describe('the members of a net.Socket Node 24 added to streams', () => {
  it('are the 25 listed, each on a Node socket', () => {
    const real = new NodeSocket()
    try {
      expect(NEWER_MEMBERS).toHaveLength(25)
      expect(NEWER_MEMBERS.filter((member) => !(member in real))).toEqual([])
    } finally {
      real.destroy()
    }
  })

  it('are on the shim\'s socket too, each of the kind Node\'s is', () => {
    const real = new NodeSocket()
    const socket = new Socket({}) as unknown as Record<string, unknown>
    try {
      expect(NEWER_MEMBERS.filter((member) => !(member in socket))).toEqual([])
      for (const member of NEWER_MEMBERS) expect(typeof socket[member], member).toBe(typeof (real as unknown as Record<string, unknown>)[member])
    } finally {
      real.destroy()
      ;(socket as unknown as { destroy: () => void }).destroy()
    }
  })

  it('read the values Node\'s read on a socket that has not connected', () => {
    const real = new NodeSocket() as unknown as Record<string, unknown>
    const socket = new Socket({}) as unknown as Record<string, unknown>
    try {
      for (const member of ACCESSORS) expect(socket[member], member).toEqual(real[member])
    } finally {
      ;(real as unknown as { destroy: () => void }).destroy()
      ;(socket as unknown as { destroy: () => void }).destroy()
    }
  })

  it('are methods a program can call: a socket that errors reads as Node\'s does', async () => {
    const socket = new Socket({})
    const stage = (socket as unknown as { map: (fn: (chunk: unknown) => unknown) => AsyncIterable<unknown> }).map((chunk) => chunk)
    expect(typeof stage[Symbol.asyncIterator]).toBe('function')
    socket.destroy()
    await expect((socket as unknown as { toArray: () => Promise<unknown[]> }).toArray()).rejects.toMatchObject({ code: 'ERR_STREAM_PREMATURE_CLOSE' })
  })
})
