// Reference: Node on Linux.
// What a peer sees when a connected socket is destroyed, with an error or without, or reset: the same program run
// against Node and against the shim over real loopback sockets.

import * as nodeNet from 'node:net'
import { describe, expect, it } from 'vitest'
import { Socket, kDial } from '../socket.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'

async function peerSees (connect: (port: number) => nodeNet.Socket, how: (socket: nodeNet.Socket) => void): Promise<string[]> {
  const seen: string[] = []
  let done!: () => void
  const closed = new Promise<void>((resolve) => { done = resolve })
  const server = nodeNet.createServer((peer) => {
    peer.on('error', (error: Error & { code?: string }) => seen.push(`error ${error.code}`))
    peer.on('end', () => seen.push('end'))
    peer.on('close', (hadError) => { seen.push(`close ${String(hadError)}`); done() })
    peer.on('data', () => how(client))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const client = connect((server.address() as nodeNet.AddressInfo).port)
  client.on('error', () => {})
  client.on('connect', () => client.write('a'))
  await closed
  server.close()
  return seen
}

const shimConnect = (port: number): nodeNet.Socket =>
  new Socket({ [kDial]: connectViaRealSocket() }).connect(port, '127.0.0.1') as unknown as nodeNet.Socket

const ways: Record<string, (socket: nodeNet.Socket) => void> = {
  'destroy()': (socket) => { socket.destroy() },
  'destroy(err)': (socket) => { socket.destroy(new Error('x')) },
  'resetAndDestroy()': (socket) => { socket.resetAndDestroy() }
}

describe('a peer of a socket that goes', () => {
  for (const [name, how] of Object.entries(ways)) {
    it(`sees after ${name} what it sees from Node`, async () => {
      const node = await peerSees((port) => nodeNet.connect(port, '127.0.0.1'), how)
      expect(await peerSees(shimConnect, how)).toEqual(node)
    })
  }
})
