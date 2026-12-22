// What `socket.write` says of a chunk that is no chunk, beside Node's.

import * as nodeNet from 'node:net'
import { describe, expect, it } from 'vitest'
import { Socket, kDial } from '../socket.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'

function thrown (socket: nodeNet.Socket): unknown[] {
  socket.on('error', () => {})
  const found = [true, 1, {}, [], null, undefined].map((chunk) => {
    try { socket.write(chunk as never); return 'ok' } catch (error) { return [(error as { code?: string }).code, (error as Error).message] }
  })
  socket.destroy()
  return found
}

describe('socket.write of a value that is no chunk', () => {
  it("throws Node's error and message", () => {
    const shim = new Socket({ [kDial]: async () => createFakeTcpSocket().socket }).connect(1, '127.0.0.1')
    expect(thrown(shim as unknown as nodeNet.Socket)).toEqual(thrown(nodeNet.connect(1, '127.0.0.1')))
  })
})
