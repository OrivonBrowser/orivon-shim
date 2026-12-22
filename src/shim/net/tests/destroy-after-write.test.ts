// `write()` then `destroy()`: what was written still arrives, the same program run against Node and against the shim
// over real loopback sockets.

import * as nodeNet from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { Socket, kDial } from '../socket.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'

type Program = (socket: nodeNet.Socket, note: (name: string) => (error?: Error | null) => void) => void

async function run (connect: (port: number) => nodeNet.Socket, program: Program): Promise<{ calls: string[], received: string }> {
  const calls: string[] = []
  let received = ''
  const server = nodeNet.createServer((peer) => {
    peer.on('data', (data) => { received += String(data) })
    peer.on('error', () => {})
    peer.on('close', () => server.close())
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const done = new Promise<void>((resolve) => { server.on('close', resolve) })
  const socket = connect((server.address() as nodeNet.AddressInfo).port)
  socket.on('error', (error) => calls.push(`error ${error.message}`))
  socket.on('connect', () => program(socket, (name) => (error) => calls.push(`${name} ${(error as { code?: string } | null)?.code ?? 'ok'}`)))
  await done
  return { calls: calls.sort(), received }
}

const shimConnect = (port: number): nodeNet.Socket =>
  new Socket({ [kDial]: connectViaRealSocket() }).connect(port, '127.0.0.1') as unknown as nodeNet.Socket

const programs: Record<string, Program> = {
  'in the same turn': (socket, note) => { socket.write('a', note('a')); socket.write('b', note('b')); socket.destroy() },
  'inside a write callback': (socket, note) => { socket.write('a', () => socket.destroy()); socket.write('b', note('b')) },
  'with an error': (socket, note) => { socket.write('a', note('a')); socket.write('b', note('b')); socket.destroy(new Error('x')) },
  'while corked': (socket, note) => { socket.cork(); socket.write('a', note('a')); socket.destroy() }
}

describe('write() then destroy()', () => {
  for (const [name, program] of Object.entries(programs)) {
    it(`does ${name} what Node does`, async () => {
      const real = await run((port) => nodeNet.connect(port, '127.0.0.1'), program)
      expect(await run(shimConnect, program)).toEqual(real)
    })
  }

  it('drops what waits on resetAndDestroy()', async () => {
    const fake = createFakeTcpSocket()
    const socket = new Socket({ [kDial]: async () => fake.socket }).connect(1, '127.0.0.1')
    await new Promise<void>((resolve) => { socket.once('connect', resolve) })
    socket.write('a')
    socket.write('dropped')
    const closed = new Promise((resolve) => { socket.once('close', resolve) })
    socket.resetAndDestroy()
    await closed
    expect(fake.written.map((chunk) => String.fromCharCode(...chunk))).not.toContain('dropped')
    expect(fake.rstSent()).toBe(true)
  })
})

describe('a reset and the close that frees its handle', () => {
  it('does not close in the turn of the reset, which a close could overtake', async () => {
    const fake = createFakeTcpSocket()
    const socket = new Socket({ [kDial]: async () => fake.socket }).connect(1, '127.0.0.1')
    await new Promise<void>((resolve) => { socket.once('connect', resolve) })
    const closed = new Promise((resolve) => { socket.once('close', resolve) })
    socket.resetAndDestroy()
    await closed
    expect(fake.rstSent()).toBe(true)
    expect(fake.closed()).toBe(false)
    await vi.waitFor(() => { expect(fake.closed()).toBe(true) }, { timeout: 10_000 })
  })
})
