// What Node's own tests of `net` and `dgram` found: each case run on Node's modules and on the shim's, over the loopback.

import * as nodeDgram from 'node:dgram'
import * as nodeNet from 'node:net'
import { describe, expect, it } from 'vitest'
import { Server } from '../server.js'
import { Socket, kDial } from '../socket.js'
import { Socket as ShimDgram } from '../dgram-socket.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { bindViaRealUdp } from '../../tests/support/real-udp-bridge.js'

interface Side { server: (options?: object) => nodeNet.Server, socket: () => nodeNet.Socket, dgram: () => nodeDgram.Socket }

const sides: Record<'node' | 'shim', Side> = {
  node: { server: (options) => nodeNet.createServer(options ?? {}), socket: () => new nodeNet.Socket(), dgram: () => nodeDgram.createSocket('udp4') },
  shim: {
    server: (options) => new Server(listenViaRealSocket(), options ?? {}) as unknown as nodeNet.Server,
    socket: () => new Socket({ [kDial]: connectViaRealSocket() }) as unknown as nodeNet.Socket,
    dgram: () => new ShimDgram(bindViaRealUdp()) as unknown as nodeDgram.Socket
  }
}

const pause = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
const bound = async (server: nodeNet.Server, options: object = { port: null, host: '127.0.0.1' }): Promise<number> => {
  await new Promise<void>((resolve) => { server.listen(options, resolve) })
  return (server.address() as { port: number }).port
}
const thrown = (run: () => void): unknown => { try { run(); return 'ran' } catch (error) { return (error as { code?: string }).code } }

async function seen (side: Side): Promise<unknown> {
  const log: unknown[] = []
  let peer: nodeNet.Socket | undefined
  const server = side.server({ pauseOnConnect: true })
  server.on('connection', (socket) => { peer = socket; socket.on('data', () => log.push('data')) })
  const port = await bound(server)
  const socket = side.socket()
  socket.connect(port, '127.0.0.1')
  log.push(socket.bufferSize)
  socket.write('12345')
  log.push(socket.bytesWritten)
  await pause(50)
  log.push('resume', socket.bytesWritten)
  peer?.resume()
  await pause(50)
  log.push(thrown(() => socket.setTimeout('100' as never)), thrown(() => socket.setTimeout(10, 1 as never)))
  socket.destroy()
  peer?.destroy()
  server.close()

  const full = side.server()
  full.maxConnections = 0
  const dropped = new Promise((resolve) => { full.on('drop', (data) => resolve(Object.keys(data as object).sort())) })
  const second = side.socket()
  second.on('error', () => {})
  second.connect(await bound(full), '127.0.0.1')
  log.push(await dropped)
  second.destroy()
  full.close()

  const udp = side.dgram()
  log.push(await new Promise((resolve) => { udp.send('héllo', 9, '127.0.0.1', (error, bytes) => resolve([error, bytes])) }))
  udp.close()
  return log
}

describe('net and dgram beside Node', () => {
  it('pauseOnConnect, bufferSize, bytesWritten, setTimeout\'s arguments, \'drop\' and send\'s byte count', async () => {
    expect(await seen(sides.shim)).toEqual(await seen(sides.node))
  })
})
