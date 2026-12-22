// `socket.destroySoon()` and `socket.bufferSize`, beside Node's: the same calls on a connected socket of each.

import { describe, expect, it } from 'vitest'
import { Server } from '../server.js'
import { Socket, kDial } from '../socket.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'

const real = process.getBuiltinModule('node:net')

async function run (server: Server, connect: (port: number) => Socket): Promise<unknown> {
  const received: Buffer[] = []
  const ended = new Promise<void>((resolve) => { server.on('connection', (peer) => { peer.on('data', (chunk: unknown) => received.push(chunk as Buffer)); peer.on('end', resolve) }) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const socket = connect((server.address() as { port: number }).port)
  await new Promise<void>((resolve) => { socket.once('connect', resolve) })
  const idle = socket.bufferSize
  socket.write('last words')
  socket.destroySoon()
  const closed = new Promise<void>((resolve) => { socket.once('close', () => resolve()) })
  await Promise.all([ended, closed])
  await new Promise<void>((resolve) => { server.close(() => resolve()) })
  return { idle, sent: Buffer.concat(received).toString(), destroyed: socket.destroyed, after: socket.bufferSize }
}

describe('socket.destroySoon()', () => {
  it('sends what was written and then destroys the socket, as Node\'s does', async () => {
    const node = await run(real.createServer() as unknown as Server, (port) => real.connect(port, '127.0.0.1') as unknown as Socket)
    const shim = await run(new Server(listenViaRealSocket()), (port) => new Socket({ [kDial]: connectViaRealSocket() }).connect(port, '127.0.0.1'))
    expect(shim).toEqual(node)
  })
})
