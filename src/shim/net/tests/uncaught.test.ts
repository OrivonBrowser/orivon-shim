// What an app's listener or callback throws, and an 'error' emitted with no listener, when the browser's answer
// arrives: Node's uncaught exception (`process.on('uncaughtException')`), never an unhandled rejection of the promise
// the answer came on (../../uncaught.ts).
//
// Node 24.22.2, measured on Linux as an unprivileged user (port 80 refused with EACCES), one process per case:
// - `dgram.createSocket('udp4').bind(80)`, no 'error' listener: the process's 'uncaughtException' listener gets the
//   bind's error (`code: 'EACCES'`, `syscall: 'bind'`, `bind EACCES 0.0.0.0:80`, origin 'uncaughtException'), from
//   the tick queue after bind() returned; with no process listener either, the process prints
//   "Emitted 'error' event on Socket instance" and exits with 1. No 'unhandledRejection'.
// - The same bind with an 'error' listener that throws: the listener gets EACCES first, then 'uncaughtException'
//   gets what it threw; with no process listener, exit 1.
// - `net.createServer().listen(80)`: the same two shapes, `listen EACCES: permission denied 0.0.0.0:80`, emitted from
//   the tick queue (`emitErrorNT`); `server.listening` false.
// The shapes of a listening server whose handle fails afterwards are in ./server-handle-fails.test.ts.

import { describe, expect, it } from 'vitest'
import { Socket as DgramSocket } from '../dgram-socket.js'
import { Server } from '../server.js'
import { Socket, kDial } from '../socket.js'
import { lookup } from '../dns.js'
import { createFakeTcpServer } from '../../tests/support/fake-tcp-server.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { createFakeUdpSocket } from '../../tests/support/fake-udp-socket.js'
import { captureUncaught, type UncaughtCapture } from '../../tests/support/uncaught-capture.js'

interface NodeShaped extends Error { code?: string, syscall?: string, address?: string, port?: number }

const denial = (words: string): Error => Object.assign(new Error(words), { name: 'OrivonError', code: 'denied' })

/** Runs `body` with the process's reports captured, and holds every case to Node's: nothing left as a rejection. */
async function heard (body: (capture: UncaughtCapture) => Promise<void>): Promise<UncaughtCapture> {
  const capture = captureUncaught()
  try {
    await body(capture)
    await capture.settle()
    return capture
  } finally {
    capture.dispose()
  }
}

const threw = (message: string) => (): never => { throw new Error(message) }

describe('a dgram bind the browser refuses (Node: EACCES)', () => {
  it('with no \'error\' listener, is the process\'s uncaught exception, as Node\'s is', async () => {
    const { uncaught, rejected } = await heard(async (capture) => {
      new DgramSocket(async () => { throw denial('the bind was not authorised') }).bind(80)
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect(uncaught).toHaveLength(1)
    expect(uncaught[0]).toMatchObject({ code: 'EACCES', syscall: 'bind', address: '0.0.0.0', port: 80 })
    expect((uncaught[0] as NodeShaped).message).toMatch(/^bind EACCES 0\.0\.0\.0:80 /)
  })

  it('with an \'error\' listener that throws, reaches the listener first and then the process, as Node\'s does', async () => {
    const seen: NodeShaped[] = []
    const { uncaught, rejected } = await heard(async (capture) => {
      const socket = new DgramSocket(async () => { throw denial('the bind was not authorised') })
      socket.on('error', (error: NodeShaped) => { seen.push(error); throw new Error('listener threw') })
      socket.bind(80)
      await capture.settle()
    })
    expect(seen.map((error) => error.code)).toEqual(['EACCES'])
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['listener threw'])
  })
})

describe('a listen the browser refuses (Node: EACCES)', () => {
  it('with no \'error\' listener, is the process\'s uncaught exception, as Node\'s is', async () => {
    const { uncaught, rejected } = await heard(async (capture) => {
      new Server(async () => { throw denial('the listener was not authorised') }).listen(80)
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect(uncaught).toHaveLength(1)
    expect(uncaught[0]).toMatchObject({ code: 'EACCES', syscall: 'listen', address: '0.0.0.0', port: 80 })
    expect((uncaught[0] as NodeShaped).message).toMatch(/^listen EACCES: permission denied 0\.0\.0\.0:80 /)
  })

  it('with an \'error\' listener that throws, reaches the listener first and then the process, as Node\'s does', async () => {
    const seen: NodeShaped[] = []
    const { uncaught, rejected } = await heard(async (capture) => {
      const server = new Server(async () => { throw denial('the listener was not authorised') })
      server.on('error', (error: NodeShaped) => { seen.push(error); throw new Error('listener threw') })
      server.listen(80)
      await capture.settle()
      expect(server.listening).toBe(false)
    })
    expect(seen.map((error) => error.code)).toEqual(['EACCES'])
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['listener threw'])
  })
})

describe('a listener of net.Server that throws is the process\'s uncaught exception', () => {
  it('\'listening\', and the server still listens', async () => {
    const fake = createFakeTcpServer({ localPort: 6881 })
    const server = new Server(async () => fake.server)
    const { uncaught, rejected } = await heard(async (capture) => {
      server.listen(6881, threw('listening threw'))
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['listening threw'])
    expect(server.listening).toBe(true)
  })

  it('\'connection\', and the next connection is still accepted, as Node accepts it', async () => {
    const fake = createFakeTcpServer()
    const server = new Server(async () => fake.server)
    const accepted: unknown[] = []
    const { uncaught, rejected } = await heard(async (capture) => {
      server.on('connection', (socket) => { accepted.push(socket); if (accepted.length === 1) throw new Error('connection threw') })
      await new Promise<void>((resolve) => { server.listen(6881, resolve) })
      fake.deliver(createFakeTcpSocket().socket)
      await capture.settle()
      fake.deliver(createFakeTcpSocket().socket)
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['connection threw'])
    expect(accepted).toHaveLength(2)
  })

  it('the callback of close()', async () => {
    const fake = createFakeTcpServer()
    const server = new Server(async () => fake.server)
    const { uncaught, rejected } = await heard(async (capture) => {
      await new Promise<void>((resolve) => { server.listen(6881, resolve) })
      server.close(threw('close threw'))
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['close threw'])
  })
})

describe('a listener of net.Socket that throws is the process\'s uncaught exception', () => {
  it('\'connect\', and the socket stays connected', async () => {
    const fake = createFakeTcpSocket()
    const socket = new Socket({ [kDial]: async () => fake.socket })
    const { uncaught, rejected } = await heard(async (capture) => {
      socket.connect(6881, '127.0.0.1', threw('connect threw'))
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['connect threw'])
    expect(socket.destroyed).toBe(false)
    socket.destroy()
  })

  it('\'data\', and the next bytes still arrive, as Node goes on reading', async () => {
    const fake = createFakeTcpSocket()
    const socket = new Socket({ [kDial]: async () => fake.socket })
    const chunks: string[] = []
    const { uncaught, rejected } = await heard(async (capture) => {
      socket.on('data', (chunk: Uint8Array) => { chunks.push(new TextDecoder().decode(chunk)); if (chunks.length === 1) throw new Error('data threw') })
      await new Promise<void>((resolve) => { socket.connect(6881, '127.0.0.1', resolve) })
      fake.push(new TextEncoder().encode('one'))
      await capture.settle()
      fake.push(new TextEncoder().encode('two'))
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['data threw'])
    expect(chunks).toEqual(['one', 'two'])
    expect(socket.destroyed).toBe(false)
    socket.destroy()
  })

  it('the callback of write()', async () => {
    const fake = createFakeTcpSocket()
    const socket = new Socket({ [kDial]: async () => fake.socket })
    const { uncaught, rejected } = await heard(async (capture) => {
      await new Promise<void>((resolve) => { socket.connect(6881, '127.0.0.1', resolve) })
      socket.write('bytes', threw('write threw'))
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['write threw'])
    socket.destroy()
  })
})

describe('a listener of dgram.Socket that throws is the process\'s uncaught exception', () => {
  it('\'listening\', never an \'error\' of the bind, and the socket stays bound', async () => {
    const fake = createFakeUdpSocket({ localPort: 6881 })
    const socket = new DgramSocket(async () => fake.socket)
    const errors: unknown[] = []
    socket.on('error', (error) => { errors.push(error) })
    const { uncaught, rejected } = await heard(async (capture) => {
      socket.bind(6881, threw('listening threw'))
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['listening threw'])
    expect(errors).toEqual([])
    expect(socket.address().port).toBe(6881)
  })

  it('\'message\', never an \'error\' of the socket, and the next datagram still arrives', async () => {
    const fake = createFakeUdpSocket()
    const socket = new DgramSocket(async () => fake.socket)
    const errors: unknown[] = []
    const received: number[] = []
    socket.on('error', (error) => { errors.push(error) })
    socket.on('message', (data: Uint8Array) => { received.push(data[0] ?? -1); if (received.length === 1) throw new Error('message threw') })
    const { uncaught, rejected } = await heard(async (capture) => {
      await new Promise<void>((resolve) => { socket.bind(0, resolve) })
      fake.deliver({ data: new Uint8Array([1]), address: '1.2.3.4', port: 6881, family: 'IPv4' })
      await capture.settle()
      fake.deliver({ data: new Uint8Array([2]), address: '1.2.3.4', port: 6881, family: 'IPv4' })
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['message threw'])
    expect(errors).toEqual([])
    expect(received).toEqual([1, 2])
  })

  it('the callback of send()', async () => {
    const fake = createFakeUdpSocket()
    const socket = new DgramSocket(async () => fake.socket)
    const { uncaught, rejected } = await heard(async (capture) => {
      await new Promise<void>((resolve) => { socket.bind(0, resolve) })
      socket.send(new Uint8Array([1]), 6881, '1.2.3.4', threw('send threw'))
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['send threw'])
  })

  it('the callback of close()', async () => {
    const fake = createFakeUdpSocket()
    const socket = new DgramSocket(async () => fake.socket)
    const { uncaught, rejected } = await heard(async (capture) => {
      await new Promise<void>((resolve) => { socket.bind(0, resolve) })
      socket.close(threw('close threw'))
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['close threw'])
  })
})

describe('a callback of dns.lookup that throws', () => {
  it('is the process\'s uncaught exception', async () => {
    const { uncaught, rejected } = await heard(async (capture) => {
      lookup('127.0.0.1', threw('lookup threw'))
      await capture.settle()
    })
    expect(rejected).toEqual([])
    expect((uncaught as Error[]).map((error) => error.message)).toEqual(['lookup threw'])
  })
})
