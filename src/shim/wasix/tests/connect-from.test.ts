// The port a connection leaves from: the one the program bound, wherever the browser can, and another where it cannot.

import { describe, expect, it } from 'vitest'
import type { SocketNet, IpAddress } from '../../wasi-p2/addresses.js'
import { parseAddress } from '../../wasi-p2/addresses.js'
import { E } from '../kernel/errno.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { loopbackPair } from '../kernel/sockets/loopback.js'
import { Option } from '../kernel/sockets/options.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { errnoOf, testCall } from './support/kernel-call.js'

const call = testCall()
const any: IpAddress = { tag: 'ipv4', val: [0, 0, 0, 0] }
const peer = { address: { tag: 'ipv4', val: [192, 0, 2, 7] } as IpAddress, port: 80 }

/** orivon.net that keeps the port each connection asked to leave from; `refuse` says which it does not make. */
function fake (refuse: (localPort: number | undefined) => string | undefined = () => undefined): { net: SocketNet, from: Array<number | undefined> } {
  const from: Array<number | undefined> = []
  const net = {
    listen: async ({ port }: { port: number }) => ({ connections: new ReadableStream(), localAddress: '0.0.0.0', localPort: port, close: async () => {} }),
    connect: async ({ localPort }: { localPort?: number }) => {
      from.push(localPort)
      const code = refuse(localPort)
      if (code !== undefined) throw Object.assign(new Error(code), { code })
      return loopbackPair({ address: parseAddress('10.0.0.5')!, port: localPort ?? 40_000 }, peer)[0]
    }
  }
  return { net: net as unknown as SocketNet, from }
}

async function connected (family: FamilyNet, port: number): Promise<TcpSocket> {
  const socket = new TcpSocket(family, 4)
  socket.setFlag(Option.REUSE_PORT, true)
  await socket.bind(call, { address: any, port })
  await socket.connect(call, peer)
  return socket
}

describe('a connection of a bound socket', () => {
  it('leaves from its port', async () => {
    const { net, from } = fake()
    await connected(new FamilyNet(net), 5000)
    expect(from).toEqual([5000])
  })

  it('leaves from another below 1024, where no page connects from', async () => {
    const { net, from } = fake()
    await connected(new FamilyNet(net), 1023)
    await connected(new FamilyNet(net), 1024)
    expect(from).toEqual([undefined, 1024])
  })

  it('is made without the port through a proxy, which refuses one', async () => {
    const { net, from } = fake((localPort) => localPort === undefined ? undefined : 'denied')
    await connected(new FamilyNet(net), 5000)
    expect(from).toEqual([5000, undefined])
  })

  it('is refused where the site may not connect', async () => {
    const { net, from } = fake(() => 'denied')
    expect(await errnoOf(async () => await connected(new FamilyNet(net), 5000))).toBe(E.ACCES)
    expect(from).toEqual([5000, undefined])
  })

  it('leaves from another beside a listener that shares the port', async () => {
    const { net, from } = fake()
    const family = new FamilyNet(net)
    const listener = new TcpSocket(family, 4)
    listener.setFlag(Option.REUSE_PORT, true)
    await listener.bind(call, { address: any, port: 5000 })
    await listener.listen(call, 5)
    await connected(family, 5000)
    expect(from).toEqual([undefined])
  })

  it('leaves from another where the port the system chose is taken', async () => {
    const taken = (localPort: number | undefined): boolean => localPort !== undefined
    const from: Array<number | undefined> = []
    const net = {
      listen: async () => ({ connections: new ReadableStream(), localAddress: '0.0.0.0', localPort: 41_000, close: async () => {} }),
      connect: async ({ localPort }: { localPort?: number }) => {
        from.push(localPort)
        if (taken(localPort)) throw Object.assign(new Error('limit'), { code: 'limit', platformCode: 'EADDRINUSE' })
        return loopbackPair({ address: parseAddress('10.0.0.5')!, port: 40_000 }, peer)[0]
      }
    }
    const family = new FamilyNet(net as unknown as SocketNet)
    await connected(family, 0)
    expect(from).toEqual([41_000, undefined])
    from.length = 0
    expect(await errnoOf(async () => await connected(family, 5000))).toBe(E.ADDRINUSE)
    expect(from).toEqual([5000])
  })

  it('binds to port 0 where every granted port is in use, and connects', async () => {
    const from: Array<number | undefined> = []
    const net = {
      listen: async () => { throw Object.assign(new Error('no free port in the granted range'), { code: 'limit', platformCode: 'EADDRINUSE' }) },
      connect: async ({ localPort }: { localPort?: number }) => {
        from.push(localPort)
        return loopbackPair({ address: parseAddress('10.0.0.5')!, port: 40_000 }, peer)[0]
      }
    }
    await connected(new FamilyNet(net as unknown as SocketNet), 0)
    expect(from).toEqual([undefined])
  })
})
