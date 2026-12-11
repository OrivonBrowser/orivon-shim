// `net.Socket` is a stream of the older stream package, so the members Node 24 added to its streams read `undefined`
// on it: the iterator helpers (`map`, `filter`, `toArray`, ...), the state accessors (`closed`, `errored`,
// `writableEnded`, ...) and `compose`. Each is read on a socket of the package beside a socket of Node's. What the
// older package has, the socket has, so a program that probes for one takes its fallback.

import { Socket as NodeSocket } from 'node:net'
import { describe, expect, it } from 'vitest'
import { Socket } from '../socket.js'

const NEWER_MEMBERS = [
  'map', 'filter', 'flatMap', 'drop', 'take', 'toArray', 'some', 'every', 'find', 'forEach', 'reduce', 'compose', 'iterator',
  'closed', 'errored', 'readableAborted', 'readableDidRead', 'readableEncoding', 'readableEnded', 'readableObjectMode',
  'writableCorked', 'writableEnded', 'writableFinished', 'writableNeedDrain', 'writableObjectMode'
]

/** What a program of the older era reads: the members the stream package of Node 12 to 14 had. */
const OLDER_MEMBERS = ['on', 'once', 'pipe', 'unpipe', 'read', 'write', 'end', 'destroy', 'pause', 'resume', 'setEncoding', 'readable', 'writable', 'destroyed', 'readableFlowing', 'readableLength', 'writableLength', 'readableHighWaterMark', 'writableHighWaterMark', 'cork', 'uncork']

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

  it('read undefined on the package\'s socket, among them map, toArray, closed and writableEnded', () => {
    const socket = new Socket({}) as unknown as Record<string, unknown>
    const present = NEWER_MEMBERS.filter((member) => socket[member] !== undefined)
    expect(present).toEqual([])
    for (const member of ['map', 'toArray', 'closed', 'writableEnded']) expect(socket[member], member).toBeUndefined()
  })

  it('are none of them methods a program can call: calling one is a TypeError, not a refusal by name', () => {
    const socket = new Socket({}) as unknown as { map: (fn: unknown) => unknown, toArray: () => unknown }
    expect(() => socket.map(() => {})).toThrow(TypeError)
    expect(() => socket.toArray()).toThrow(TypeError)
  })

  it('leave the members the older package has', () => {
    const socket = new Socket({}) as unknown as Record<string, unknown>
    expect(OLDER_MEMBERS.filter((member) => !(member in socket))).toEqual([])
  })
})
