// A socket bound to one address receives only what is sent to it, also where it shares a listener or a datagram socket
// of orivon.net, and one kept to the loopback hears this computer alone.

import { describe, expect, it } from 'vitest'
import type { TcpServer, UdpSocket as OrivonUdpSocket } from '../../../contracts/handles.js'
import { createFakeTcpServer, type FakeTcpServer } from '../../tests/support/fake-tcp-server.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { createFakeUdpSocket, type FakeUdpSocket } from '../../tests/support/fake-udp-socket.js'
import { parseAddress, type IpAddress, type SocketNet } from '../../wasi-p2/addresses.js'
import type { Endpoint } from '../kernel/sockets/address.js'
import { E } from '../kernel/sockets/errnos.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { Option } from '../kernel/sockets/options.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import type { Call } from '../kernel/types.js'

const PORT = 8080
const at = (address: string): Endpoint => ({ address: parseAddress(address) as IpAddress, port: PORT })
const call = {} as Call
const settled = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 10)) }

interface Outside { net: FamilyNet, listens: Array<{ scope?: string, address?: string }>, servers: FakeTcpServer[], binds: Array<{ scope?: string, address?: string }>, datagrams: FakeUdpSocket[] }

/** orivon.net of a computer with 192.168.1.5, which opens a port twice unless `onePerPort`. */
function outside (onePerPort = false, ignoresAddress = false): Outside {
  const listens: Outside['listens'] = []
  const binds: Outside['binds'] = []
  const servers: FakeTcpServer[] = []
  const datagrams: FakeUdpSocket[] = []
  const inUse = (): Error => Object.assign(new Error('in use'), { code: 'failed', platformCode: 'EADDRINUSE' })
  const opened = (asked: { scope?: string, address?: string }): string => (ignoresAddress ? undefined : asked.address) ?? (asked.scope === 'local' ? '127.0.0.1' : '0.0.0.0')
  const net = new FamilyNet({
    listen: async (asked: { port: number, scope?: string, address?: string }) => {
      if (onePerPort && servers.length > 0) throw inUse()
      listens.push(asked)
      const server = createFakeTcpServer({ localAddress: opened(asked), localPort: asked.port })
      servers.push(server)
      return server.server as TcpServer
    },
    udpBind: async (asked: { port: number, scope?: string, address?: string }) => {
      if (onePerPort && datagrams.length > 0) throw inUse()
      binds.push(asked)
      const socket = createFakeUdpSocket({ localAddress: opened(asked), localPort: asked.port })
      datagrams.push(socket)
      return socket.socket as OrivonUdpSocket
    },
    localAddresses: async () => [{ address: '192.168.1.5', family: 'IPv4' }]
  } as unknown as SocketNet)
  return { net, listens, servers, binds, datagrams }
}

const BINDTODEVICE = (socket: TcpSocket | UdpSocket): void => { socket.options.device = 1 }

async function listener (net: FamilyNet, address: string, setup: (socket: TcpSocket) => void = () => {}): Promise<TcpSocket> {
  const socket = new TcpSocket(net, 4)
  setup(socket)
  await socket.bind(call, at(address))
  await socket.listen(call, 16)
  return socket
}

/** A connection from a peer to `localAddress`, and which of `sockets` it reached. */
async function arrives (server: FakeTcpServer, localAddress: string, sockets: TcpSocket[]): Promise<boolean[]> {
  server.deliver({ ...createFakeTcpSocket().socket, localAddress, remoteAddress: '192.168.1.9' })
  await settled()
  return sockets.map((socket) => socket.readiness().readable)
}

describe('two listeners of one program on one port', () => {
  it('each open the address it bound, in either order', async () => {
    for (const order of [['192.168.1.5', '127.0.0.1'], ['127.0.0.1', '192.168.1.5']] as const) {
      const computer = outside()
      for (const address of order) await listener(computer.net, address)
      expect(computer.listens.map((asked) => asked.address)).toEqual(order)
    }
  })

  it('share a listener on every interface, the loopback one hearing this computer alone', async () => {
    const computer = outside(true)
    const sockets = [await listener(computer.net, '192.168.1.5'), await listener(computer.net, '127.0.0.1')]
    expect(computer.servers).toHaveLength(1)
    expect(await arrives(computer.servers[0] as FakeTcpServer, '192.168.1.5', sockets)).toEqual([true, false])
  })

  it('leave what the other\'s address is sent alone once that one has closed', async () => {
    const computer = outside(true)
    const [network, loopback] = [await listener(computer.net, '192.168.1.5'), await listener(computer.net, '127.0.0.1')]
    network.release()
    expect(await arrives(computer.servers[0] as FakeTcpServer, '192.168.1.5', [loopback])).toEqual([false])
  })

  it('share a listener on every interface, and one bound to an address keeps to it when the wide one has closed', async () => {
    const computer = outside(true)
    const shared = (socket: TcpSocket): void => { socket.options.setFlag(Option.REUSE_PORT, true) }
    const wide = await listener(computer.net, '0.0.0.0', shared)
    const one = await listener(computer.net, '192.168.1.5', shared)
    wide.release()
    expect(await arrives(computer.servers[0] as FakeTcpServer, '10.8.0.2', [one])).toEqual([false])
    expect(await arrives(computer.servers[0] as FakeTcpServer, '192.168.1.5', [one])).toEqual([true])
  })

  it('give a connection from this computer to the loopback one', async () => {
    const computer = outside()
    const sockets = [await listener(computer.net, '127.0.0.1')]
    expect(await arrives(computer.servers[0] as FakeTcpServer, '127.0.0.1', sockets)).toEqual([true])
  })
})

describe('a browser that opens every address for the one asked', () => {
  it('gives the program only the connections made to the address it bound', async () => {
    const computer = outside(false, true)
    const sockets = [await listener(computer.net, '192.168.1.5')]
    const server = computer.servers[0] as FakeTcpServer
    expect(await arrives(server, '10.8.0.2', sockets)).toEqual([false])
    expect(await arrives(server, '127.0.0.1', sockets)).toEqual([false])
    expect(await arrives(server, '192.168.1.5', sockets)).toEqual([true])
  })
})

describe('a socket kept to the loopback device', () => {
  it('listens on the loopback, whatever address it bound', async () => {
    const computer = outside()
    const socket = await listener(computer.net, '0.0.0.0', BINDTODEVICE)
    expect(computer.listens).toMatchObject([{ scope: 'local' }])
    expect(socket.localEndpoint()).toEqual(at('0.0.0.0'))
  })

  it('takes no connection from another computer where it is kept to it after listening', async () => {
    const computer = outside()
    const socket = await listener(computer.net, '0.0.0.0')
    BINDTODEVICE(socket)
    expect(await arrives(computer.servers[0] as FakeTcpServer, '192.168.1.5', [socket])).toEqual([false])
  })

  it('opens a datagram socket bound to the loopback broadcast address on the loopback', async () => {
    const computer = outside()
    await new UdpSocket(computer.net, 4).bind(call, at('127.255.255.255'))
    expect(computer.binds).toMatchObject([{ scope: 'local' }])
  })

  it('opens its datagram socket on the loopback', async () => {
    const computer = outside()
    const socket = new UdpSocket(computer.net, 4)
    BINDTODEVICE(socket)
    await socket.bind(call, at('0.0.0.0'))
    expect(computer.binds).toMatchObject([{ scope: 'local' }])
  })
})

describe('two datagram sockets of one program on one port', () => {
  const reuse = (socket: UdpSocket): UdpSocket => { socket.options.setFlag(Option.REUSE_ADDR, true); return socket }

  it('each open the address it bound', async () => {
    const computer = outside()
    for (const address of ['192.168.1.5', '127.0.0.1']) await reuse(new UdpSocket(computer.net, 4)).bind(call, at(address))
    expect(computer.binds.map((asked) => asked.address)).toEqual(['192.168.1.5', '127.0.0.1'])
  })

  it('share one on every interface, the loopback one hearing this computer alone', async () => {
    const computer = outside(true)
    const wide = reuse(new UdpSocket(computer.net, 4))
    const loopback = reuse(new UdpSocket(computer.net, 4))
    await wide.bind(call, at('0.0.0.0'))
    await loopback.bind(call, at('127.0.0.1'))
    expect(computer.datagrams).toHaveLength(1)
    // Senders are shared out by their port: every one of these from outside is the wide socket's.
    for (const port of [50_000, 50_001]) computer.datagrams[0]?.deliver({ data: new Uint8Array([1]), address: '192.168.1.9', port, family: 'IPv4' })
    await settled()
    expect([wide.readiness().readable, loopback.readiness().readable]).toEqual([true, false])
  })
})

describe('what a socket kept to the loopback device sends', () => {
  const kept = <T extends TcpSocket | UdpSocket>(socket: T): T => { BINDTODEVICE(socket); return socket }

  it('does not leave this computer', async () => {
    const computer = outside()
    for (const address of ['192.168.1.9', '203.0.113.7']) {
      await expect(kept(new TcpSocket(computer.net, 4)).connect(call, at(address))).rejects.toMatchObject({ errno: E.NETUNREACH })
      await expect(kept(new UdpSocket(computer.net, 4)).connect(call, at(address))).rejects.toMatchObject({ errno: E.NETUNREACH })
      await expect(kept(new UdpSocket(computer.net, 4)).send(call, new Uint8Array(3), { to: at(address) })).rejects.toMatchObject({ errno: E.NETUNREACH })
    }
    const group = kept(new UdpSocket(computer.net, 4))
    await group.send(call, new Uint8Array(3), { to: at('239.1.1.1') })
    await settled()
    expect(computer.datagrams.flatMap((datagram) => datagram.sent)).toEqual([])
  })

  it('still reaches this computer', async () => {
    const computer = outside()
    const socket = kept(new UdpSocket(computer.net, 4))
    for (const address of ['127.0.0.1', '192.168.1.5']) await expect(socket.send(call, new Uint8Array(3), { to: at(address) })).resolves.toBe(3)
    await settled()
    expect(computer.datagrams.flatMap((datagram) => datagram.sent)).toHaveLength(2)
  })
})
