// The 'lookup' event of a connect by name that names no `lookup` of its own, beside Node's.

import * as nodeNet from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Socket, kDial } from '../socket.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'

async function record (socket: nodeNet.Socket): Promise<unknown[][]> {
  const log: unknown[][] = []
  socket.on('lookup', (error: (Error & { code?: string, syscall?: string, hostname?: string }) | null, address, family, host) => {
    log.push(['lookup', error?.code ?? null, address, family, host])
  })
  socket.on('error', (error: Error & { code?: string, syscall?: string, hostname?: string }) => { log.push(['error', error.code, error.syscall, error.hostname, error.message]) })
  socket.on('connect', () => { log.push(['connect']); socket.destroy() })
  await new Promise((resolve) => socket.once('close', resolve))
  return log
}

describe("the 'lookup' event of a connect by name", () => {
  it('comes before connect, as in Node', async () => {
    const server = nodeNet.createServer((peer) => peer.on('error', () => {}))
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const { port } = server.address() as nodeNet.AddressInfo
    const real = await record(nodeNet.connect({ port, host: 'localhost', family: 4 }))
    server.close()
    const shim = new Socket({ [kDial]: async () => createFakeTcpSocket().socket }).connect(port, 'localhost')
    expect(await record(shim as unknown as nodeNet.Socket)).toEqual(real)
  })

  it('carries the resolver error of a name that does not resolve', async () => {
    const real = await record(nodeNet.connect({ port: 1, host: 'a..b' }))
    const refused = Object.assign(new Error('no such host'), { name: 'OrivonError', code: 'unreachable', platformCode: 'ENOTFOUND' })
    const shim = new Socket({ [kDial]: async () => { throw refused } }).connect(1, 'a..b')
    expect(await record(shim as unknown as nodeNet.Socket)).toEqual(real)
  })
})

describe("a 'lookup' listener on a connect by name the browser dials", () => {
  afterEach(() => { vi.unstubAllGlobals() })

  function resolving (address: string, reached = address): { socket: () => Socket, dials: string[] } {
    vi.stubGlobal('orivon', { net: { lookup: async () => [{ address, family: 'IPv4' }] } })
    const dials: string[] = []
    return { dials, socket: () => new Socket({ [kDial]: async ({ host }) => { dials.push(host); return createFakeTcpSocket({ remoteAddress: reached }).socket } }) }
  }

  it('hears the address before anything is dialled, and may stop the dial', async () => {
    const broker = resolving('127.0.0.1')
    const socket = broker.socket().connect(80, 'inward.test')
    const heard: unknown[] = []
    socket.on('lookup', (_error, address) => { heard.push(address); socket.destroy() })
    socket.write('request')
    socket.on('error', () => {})
    await new Promise((resolve) => socket.once('close', resolve))
    expect(heard).toEqual(['127.0.0.1'])
    expect(broker.dials).toEqual([])
  })

  it('hears it once where the connect goes to that address, and again where it goes to another', async () => {
    for (const [reached, expected] of [['192.0.2.1', ['192.0.2.1']], ['192.0.2.2', ['192.0.2.1', '192.0.2.2']]] as const) {
      const broker = resolving('192.0.2.1', reached)
      const log = await record(broker.socket().connect(80, 'name.test') as unknown as nodeNet.Socket)
      expect(log.filter(([what]) => what === 'lookup').map(([, , address]) => address)).toEqual(expected)
      expect(broker.dials).toEqual(['name.test'])
    }
  })
})
