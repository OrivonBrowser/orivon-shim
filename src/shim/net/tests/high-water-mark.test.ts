// Reference: Node on Linux.
// The high-water marks given to a connect, the same program run against Node and against the shim.

import * as nodeNet from 'node:net'
import * as nodeTls from 'node:tls'
import { describe, expect, it } from 'vitest'
import { Socket, createConnectFactory } from '../socket.js'
import { TLSSocket } from '../tls.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'

const given = [{ highWaterMark: 5 }, { writableHighWaterMark: 6 }, { readableHighWaterMark: 7 }, { highWaterMark: 8, writableHighWaterMark: 9 }, {}]

const marks = (socket: { writableHighWaterMark: number, readableHighWaterMark: number, destroy: () => unknown, on: (event: string, listener: () => void) => unknown }): number[] => {
  socket.on('error', () => {})
  const found = [socket.writableHighWaterMark, socket.readableHighWaterMark]
  socket.destroy()
  return found
}

describe('highWaterMark given to a connect', () => {
  const connect = createConnectFactory(async () => createFakeTcpSocket().socket)

  for (const options of given) {
    it(`${JSON.stringify(options)} reads as Node's on a net and on a TLS socket`, () => {
      expect(marks(connect({ port: 1, ...options }))).toEqual(marks(nodeNet.connect({ port: 1, ...options })))
      expect(marks(new Socket(options))).toEqual(marks(new nodeNet.Socket(options as nodeNet.SocketConstructorOpts)))
      expect(marks(new TLSSocket(undefined, options as never))).toEqual(marks(nodeTls.connect({ port: 1, ...options })))
    })
  }
})
