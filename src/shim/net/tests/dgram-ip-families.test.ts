// A `udp6` socket in a browser that opens IPv6 sockets (`family`): what it binds, `address()`, the sender of an IPv4
// datagram as `::ffff:a.b.c.d`, the errors for an address of the other family (Node 24.11.1's, measured on loopback),
// and the time to live of `setTTL` on the datagrams. A browser without the option is what the other dgram tests run in.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { Datagram, UdpSocket } from '../../../contracts/handles.js'
import type { Socket } from '../dgram-socket.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
interface Asked { port: number, scope?: string, family?: string }

interface Fake { asked: Asked[], sent: Datagram[], deliver: (datagram: Datagram) => void }

/** A browser whose sockets record what they are asked to send, and hear what `deliver` gives them. */
function install (families = true): Fake {
  const fake: Fake = { asked: [], sent: [], deliver: () => {} }
  const udpBind = async (options: Asked): Promise<UdpSocket> => {
    fake.asked.push({ ...options })
    const network = options.scope === 'network'
    const six = families && (options.family === 'ipv6' || options.family === 'both')
    return {
      id: 'udp', closed: new Promise<void>(() => {}), close: async () => {},
      readable: new ReadableStream<Datagram>({ start: (controller) => { fake.deliver = (datagram) => { controller.enqueue(datagram) } } }),
      writable: new WritableStream<Datagram>({ write: (datagram) => { fake.sent.push(datagram) } }),
      localAddress: six ? (network ? '::' : '::1') : (network ? '0.0.0.0' : '127.0.0.1'),
      localPort: 4000,
      ...(families ? { datagramTtl: true } : {}),
      droppedInbound: 0, droppedOutbound: 0, refusals: new ReadableStream()
    } as unknown as UdpSocket
  }
  ;(globalThis as GlobalWithOrivon).orivon = { net: { udpBind, ...(families ? { localAddresses: async () => [] } : {}) } } as unknown as Orivon
  return fake
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

const load = async (): Promise<typeof import('../dgram.js')> => await import('../dgram.js')

async function bound (type: unknown, ...args: unknown[]): Promise<Socket> {
  const dgram = await load()
  const socket = dgram.createSocket(type)
  await new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.bind(...args, resolve) })
  return socket
}

/** The error a send gives its callback, or null. */
async function sent (socket: Socket, ...to: unknown[]): Promise<NodeJS.ErrnoException | null> {
  return await new Promise((resolve) => { socket.send('x', ...to, (error: NodeJS.ErrnoException | null) => { resolve(error) }) })
}

describe('udp6 in a browser with IPv6 sockets', () => {
  it.each([
    ['udp6', [0], 'both', '::'],
    ['udp6', [0, '::1'], 'ipv6', '::1'],
    [{ type: 'udp6', ipv6Only: true }, [0], 'ipv6', '::'],
    ['udp4', [0], undefined, '0.0.0.0']
  ] as const)('%o bound at %o asks for %s and address() answers %s', async (type, args, family, address) => {
    const fake = install()
    const socket = await bound(type, ...args)
    expect(fake.asked[0]?.family).toBe(family)
    expect(socket.address()).toEqual({ address, family: address.includes(':') ? 'IPv6' : 'IPv4', port: 4000 })
  })

  it.each([['udp4', '::1'], ['udp6', '127.0.0.1']])('refuses to bind %s at %s as EINVAL', async (type, address) => {
    install()
    await expect(bound(type, 0, address)).rejects.toMatchObject({ code: 'EINVAL', syscall: 'bind', message: `bind EINVAL ${address}` })
  })

  it('writes an IPv4 sender as ::ffff:a.b.c.d, and answers it there', async () => {
    const fake = install()
    const socket = await bound('udp6', 0)
    const heard = new Promise<unknown>((resolve) => { socket.once('message', (_message: unknown, rinfo: unknown) => { resolve(rinfo) }) })
    fake.deliver({ data: new Uint8Array([1]), address: '203.0.113.5', port: 9, family: 'IPv4' })
    expect(await heard).toEqual({ address: '::ffff:203.0.113.5', family: 'IPv6', port: 9, size: 1 })
    expect(await sent(socket, 9, '::ffff:203.0.113.5')).toBeNull()
    expect(fake.sent[0]).toMatchObject({ address: '203.0.113.5', family: 'IPv4' })
  })

  it('hears its peer only when connected to a mapped address', async () => {
    const fake = install()
    const socket = await bound('udp6', 0)
    await new Promise<void>((resolve) => { socket.connect(9, '::ffff:203.0.113.5', resolve) })
    expect(socket.remoteAddress()).toEqual({ address: '::ffff:203.0.113.5', family: 'IPv6', port: 9 })
    const heard = new Promise<{ port: number }>((resolve) => { socket.once('message', (_message: unknown, rinfo: { port: number }) => { resolve(rinfo) }) })
    fake.deliver({ data: new Uint8Array(1), address: '203.0.113.6', port: 9, family: 'IPv4' })
    fake.deliver({ data: new Uint8Array(1), address: '203.0.113.5', port: 9, family: 'IPv4' })
    expect(await heard).toMatchObject({ address: '::ffff:203.0.113.5' })
  })

  it('gives the errors of Node for an address the socket cannot reach, and sends to ::1 by default', async () => {
    const fake = install()
    const six = await bound('udp6', 0)
    expect(await sent(six, 9, '127.0.0.1')).toMatchObject({ code: 'EINVAL', message: 'send EINVAL 127.0.0.1:9' })
    expect(await sent(six, 9)).toBeNull()
    expect(fake.sent.map((datagram) => datagram.address)).toEqual(['::1'])
    const only = await bound({ type: 'udp6', ipv6Only: true }, 0)
    expect(await sent(only, 9, '::ffff:127.0.0.1')).toMatchObject({ code: 'ENETUNREACH', message: 'send ENETUNREACH ::ffff:127.0.0.1:9' })
    const four = await bound('udp4', 0)
    expect(await sent(four, 9, '::1')).toMatchObject({ code: 'EINVAL', message: 'send EINVAL ::1:9' })
  })

  it('refuses a udp6 connect to an IPv4 address as EINVAL', async () => {
    install()
    const socket = await bound('udp6', 0)
    const error = await new Promise((resolve) => { socket.connect(9, '127.0.0.1', resolve) })
    expect(error).toMatchObject({ code: 'EINVAL', message: 'connect EINVAL 127.0.0.1:9' })
  })

  it('carries a time to live below the system\'s on each datagram, and none at or above it', async () => {
    const fake = install()
    const socket = await bound('udp4', 0)
    await sent(socket, 9, '203.0.113.5')
    socket.setTTL(3)
    await sent(socket, 9, '203.0.113.5')
    socket.setTTL(128)
    await sent(socket, 9, '203.0.113.5')
    expect(fake.sent.map((datagram) => datagram.ttl)).toEqual([undefined, 3, undefined])
    expect(() => socket.setTTL(0)).toThrow('setTTL EINVAL')
    expect(() => socket.setTTL(256)).toThrow('setTTL EINVAL')
  })

  it('is as before in a browser without the option', async () => {
    const fake = install(false)
    const socket = await bound('udp6', 0)
    expect(fake.asked[0]).toEqual({ port: 0, scope: 'network' })
    expect(socket.address()).toMatchObject({ address: '0.0.0.0', family: 'IPv4' })
    socket.setTTL(3)
    expect(await sent(socket, 9, '127.0.0.1')).toBeNull()
    expect(fake.sent[0]).not.toHaveProperty('ttl')
  })
})
