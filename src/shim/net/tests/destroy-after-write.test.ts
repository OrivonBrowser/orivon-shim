// `write()` then `destroy()`: what was written still arrives, the same program run against Node and against the shim
// over real loopback sockets.

import * as nodeNet from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { Socket, kDial } from '../socket.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { captureUncaught } from '../../tests/support/uncaught-capture.js'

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

// A 'connect' listener that destroys the socket has turned the peer away: what waited for the connection stays here.
describe('write() before the connection, then destroy() by a listener of \'connect\'', () => {
  async function turnedAway (connect: (port: number) => nodeNet.Socket, writes: number, listener: (socket: nodeNet.Socket) => void): Promise<{ calls: string[], received: string }> {
    const calls: string[] = []
    let received = ''
    let closed!: () => void
    const done = new Promise<void>((resolve) => { closed = resolve })
    const server = nodeNet.createServer((peer) => {
      peer.on('data', (data) => { received += String(data) })
      peer.on('error', () => {})
      peer.on('close', () => { server.close(); closed() })
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const socket = connect((server.address() as nodeNet.AddressInfo).port)
    socket.on('error', () => {})
    socket.on('connect', () => listener(socket))
    for (let at = 0; at < writes; at++) socket.write(`secret${at}`, (error) => calls.push(error == null ? 'sent' : 'failed'))
    await done
    await new Promise((resolve) => setImmediate(resolve))
    return { calls, received }
  }

  it.each([1, 3])('sends nothing of %i waiting writes, as Node does', async (writes) => {
    const real = await turnedAway((port) => nodeNet.connect(port, '127.0.0.1'), writes, (socket) => socket.destroy())
    const ours = await turnedAway(shimConnect, writes, (socket) => socket.destroy())
    expect(ours.received).toBe('')
    expect(real.received).toBe('')
    expect(ours.calls).toEqual(real.calls)
  })

  it('sends what is written after a listener threw, once the app took the throw and destroys', async () => {
    const fake = createFakeTcpSocket()
    const socket = new Socket({ [kDial]: async () => fake.socket }).connect(1, '127.0.0.1')
    socket.on('connect', () => { throw new Error('the listener\'s own') })
    const capture = captureUncaught()
    try {
      socket.write('a')
      socket.write('b')
      await capture.settle()
      await capture.settle()
    } finally { capture.dispose() }
    expect(capture.uncaught).toHaveLength(1)
    for (const text of ['c', 'd', 'e']) socket.write(text)
    const closed = new Promise((resolve) => { socket.once('close', resolve) })
    socket.destroy()
    await closed
    expect(Buffer.concat(fake.written).toString()).toBe('abcde')
  })

  it('still sends what that listener itself writes before it destroys', async () => {
    const ours = await turnedAway(shimConnect, 0, (socket) => { socket.write('a'); socket.write('b'); socket.destroy() })
    expect(ours.received).toBe('ab')
  })
})
