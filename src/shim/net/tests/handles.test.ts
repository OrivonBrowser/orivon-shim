// `net._createServerHandle` and `dgram._createSocketHandle`: the handles of the shim's own that `server.listen` and
// `socket.bind` take, and the error numbers of those that cannot be made, beside Node's.

import * as nodeNet from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakePortBroker } from '../../tests/support/fake-port-broker.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Handle = { listen: (backlog: number) => number, bind: (ip: string, port: number) => number, getsockname: (out: Record<string, unknown>) => number, send: (...args: unknown[]) => number, fd: number }
type Make = (...args: unknown[]) => unknown

const nodeMake = (nodeNet as unknown as { _createServerHandle: Make })._createServerHandle

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

function install (): ReturnType<typeof createFakePortBroker> {
  const broker = createFakePortBroker()
  ;(globalThis as GlobalWithOrivon).orivon = { net: { listen: broker.listen, udpBind: broker.udpBind } } as unknown as Orivon
  return broker
}

describe('net._createServerHandle', () => {
  // libuv numbers an error by the host system.
  const asNode = async (address: string | null, port: number, type: number): Promise<void> => {
    const { _createServerHandle } = await import('../net.js')
    expect(_createServerHandle(address, port, type)).toBe(nodeMake(address, port, type))
  }
  it.runIf(HOST_IS_LINUX)('answers Node\'s error number for an address the computer has not', async () => { await asNode('192.0.2.1', 0, 4) })
  // Root binds port 80, so there Node has no error number to answer.
  it.runIf(HOST_IS_LINUX && process.getuid?.() !== 0)('answers Node\'s error number for a port an ordinary user may not bind', async () => { await asNode(null, 80, 4) })

  it('answers a handle that server.listen takes, directly or as { handle }', async () => {
    const broker = install()
    const net = await import('../net.js')
    for (const wrap of [(handle: unknown) => handle, (handle: unknown) => ({ handle })]) {
      const handle = net._createServerHandle('127.0.0.1', 8123, 4) as Handle
      const out: Record<string, unknown> = {}
      expect([handle.getsockname(out), out, handle.listen(511), handle.fd]).toEqual([0, { address: '127.0.0.1', port: 8123, family: 'IPv4' }, 0, -1])
      const server = net.createServer()
      await new Promise<void>((resolve) => { server.listen(wrap(handle), resolve) })
      expect(server.address()).toEqual({ address: '127.0.0.1', port: 8123, family: 'IPv4' })
      await new Promise<void>((resolve) => { server.close(() => resolve()) })
    }
    expect(broker.log.filter((line) => line === 'tcp listen 8123')).toHaveLength(2)
  })
})

describe('dgram._createSocketHandle', () => {
  it('answers the error number of an address it cannot bind, and a handle socket.bind takes', async () => {
    const broker = install()
    const dgram = await import('../dgram.js')
    expect(dgram._createSocketHandle('192.0.2.1', 0, 'udp4')).toBe(-99)
    const handle = dgram._createSocketHandle('127.0.0.1', 8124, 'udp4') as Handle
    expect(handle.bind('127.0.0.1', 8124)).toBe(0)
    const socket = dgram.createSocket('udp4')
    await new Promise<void>((resolve) => { socket.bind(handle, resolve) })
    expect(broker.log).toContain('udp bound 8124')
    socket.close()
  })

  it('sends a datagram over a socket of its own and reports it on the request', async () => {
    const broker = install()
    const dgram = await import('../dgram.js')
    const handle = dgram._createSocketHandle('127.0.0.1', 8125, 'udp4') as Handle
    const sent = await new Promise<unknown[]>((resolve) => {
      expect(handle.send({ oncomplete: (...args: unknown[]) => resolve(args) }, [Buffer.from('hi')], 1, 9000, '127.0.0.1')).toBe(0)
    })
    expect(sent).toEqual([0, 2])
    expect(broker.log).toContain('udp bound 8125')
  })
})
