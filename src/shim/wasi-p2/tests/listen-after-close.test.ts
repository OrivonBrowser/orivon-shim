// wasi:sockets: a program drops a listener or a UDP socket and listens or binds on its port again, before the broker
// has answered the close. A native program's drop closes the descriptor and frees the port at once, so the next
// listen or bind on it succeeds. Here the drop is a request to the broker, which holds the port from the moment a
// listen or bind arrives until the close of its handle is answered, so the next one waits for that answer (as the
// `net` and `dgram` shims do, ../../port-releases.ts). The broker is tests/support/fake-port-broker.ts. What the
// guest sees is WASI's own: the second listen or bind succeeds, and a port that is really held is `address-in-use`.

import { describe, expect, it } from 'vitest'
import { createFakePortBroker } from '../../tests/support/fake-port-broker.js'
import type { IpSocketAddress, SocketNet } from '../addresses.js'
import { socketInterfaces } from '../sockets.js'
import type { TcpSocket } from '../tcp.js'
import type { UdpSocket } from '../udp.js'

const loopback = (port: number): IpSocketAddress => ({ tag: 'ipv4', val: { port, address: [127, 0, 0, 1] } })

type Broker = ReturnType<typeof createFakePortBroker>
type Interfaces = ReturnType<typeof socketInterfaces>

function interfacesOf (broker: Broker): Interfaces {
  return socketInterfaces({ listen: broker.listen, udpBind: broker.udpBind } as unknown as SocketNet)
}

/** A TCP socket bound to `port` with its listen started, as wasi-libc's bind() then listen() leave it. */
function listener (interfaces: Interfaces, port: number): TcpSocket {
  const socket = (interfaces['wasi:sockets/tcp-create-socket']?.createTcpSocket as (family: string) => TcpSocket)('ipv4')
  socket.startBind({}, loopback(port))
  socket.finishBind()
  socket.startListen()
  return socket
}

/** A UDP socket with its bind to `port` started. */
function udpSocket (interfaces: Interfaces, port: number): UdpSocket {
  const socket = (interfaces['wasi:sockets/udp-create-socket']?.createUdpSocket as (family: string) => UdpSocket)('ipv4')
  socket.startBind({}, loopback(port))
  return socket
}

/** What the guest's finish-listen or finish-bind ends with: `listening`, `bound`, or the WASI error code it threw. */
async function outcome (finish: Promise<void>, done: string): Promise<string> {
  try {
    await finish
    return done
  } catch (error) {
    return String(error)
  }
}

describe('wasi:sockets/tcp: drop a listener, then listen on its port', () => {
  it('listens when the listener was dropped while its listen was on its way', async () => {
    const broker = createFakePortBroker()
    const interfaces = interfacesOf(broker)
    const first = listener(interfaces, 4001)
    first[Symbol.dispose]()
    const second = listener(interfaces, 4001)

    expect(await outcome(second.finishListen(), 'listening')).toBe('listening')
    expect(broker.log).toEqual(['tcp listen 4001', 'tcp listening 4001', 'tcp close 4001', 'tcp released 4001', 'tcp listen 4001', 'tcp listening 4001'])
    expect(second.isListening()).toBe(true)
  })

  it('listens when the listener was listening', async () => {
    const broker = createFakePortBroker()
    const interfaces = interfacesOf(broker)
    const first = listener(interfaces, 4001)
    await first.finishListen()
    first[Symbol.dispose]()
    const second = listener(interfaces, 4001)

    expect(await outcome(second.finishListen(), 'listening')).toBe('listening')
    expect(broker.log.slice(2)).toEqual(['tcp close 4001', 'tcp released 4001', 'tcp listen 4001', 'tcp listening 4001'])
  })

  it('never sends a listen whose socket was dropped while it waited, and the one behind it listens', async () => {
    const broker = createFakePortBroker()
    const interfaces = interfacesOf(broker)
    listener(interfaces, 4001)[Symbol.dispose]()
    listener(interfaces, 4001)[Symbol.dispose]()
    const third = listener(interfaces, 4001)

    expect(await outcome(third.finishListen(), 'listening')).toBe('listening')
    expect(broker.log.filter((line) => line === 'tcp listen 4001')).toHaveLength(2)
  })

  it('sends a listen on another port at once', () => {
    const broker = createFakePortBroker()
    const interfaces = interfacesOf(broker)
    listener(interfaces, 4001)[Symbol.dispose]()
    listener(interfaces, 4002)
    expect(broker.log).toEqual(['tcp listen 4001', 'tcp listen 4002'])
  })
})

describe('wasi:sockets/udp: drop a socket, then bind its port', () => {
  it('binds when the socket was dropped while its bind was on its way', async () => {
    const broker = createFakePortBroker()
    const interfaces = interfacesOf(broker)
    udpSocket(interfaces, 5353)[Symbol.dispose]()
    const second = udpSocket(interfaces, 5353)

    expect(await outcome(second.finishBind(), 'bound')).toBe('bound')
    expect(broker.log).toEqual(['udp bind 5353', 'udp bound 5353', 'udp close 5353', 'udp released 5353', 'udp bind 5353', 'udp bound 5353'])
    expect(second.localAddress()).toEqual(loopback(5353))
  })

  it('binds when the socket was bound', async () => {
    const broker = createFakePortBroker()
    const interfaces = interfacesOf(broker)
    const first = udpSocket(interfaces, 5353)
    await first.finishBind()
    first[Symbol.dispose]()
    const second = udpSocket(interfaces, 5353)

    expect(await outcome(second.finishBind(), 'bound')).toBe('bound')
    expect(broker.log.slice(2)).toEqual(['udp close 5353', 'udp released 5353', 'udp bind 5353', 'udp bound 5353'])
  })

  it('never sends a bind whose socket was dropped while it waited, and the one behind it binds', async () => {
    const broker = createFakePortBroker()
    const interfaces = interfacesOf(broker)
    udpSocket(interfaces, 5353)[Symbol.dispose]()
    udpSocket(interfaces, 5353)[Symbol.dispose]()
    const third = udpSocket(interfaces, 5353)

    expect(await outcome(third.finishBind(), 'bound')).toBe('bound')
    expect(broker.log.filter((line) => line === 'udp bind 5353')).toHaveLength(2)
  })
})

describe('wasi:sockets: a port that is really held is address-in-use, after one answer of the broker', () => {
  it('tcp: another program holds the port', async () => {
    const broker = createFakePortBroker()
    broker.occupy('tcp', 4001)
    expect(await outcome(listener(interfacesOf(broker), 4001).finishListen(), 'listening')).toBe('address-in-use')
    expect(broker.log).toEqual(['tcp listen 4001', 'tcp refused 4001'])
  })

  it('tcp: another listener of the program holds it, and nothing waits without a drop', async () => {
    const broker = createFakePortBroker()
    const interfaces = interfacesOf(broker)
    const first = listener(interfaces, 4001)
    const second = listener(interfaces, 4001)
    expect(broker.log).toEqual(['tcp listen 4001', 'tcp listen 4001'])
    expect(await outcome(first.finishListen(), 'listening')).toBe('listening')
    expect(await outcome(second.finishListen(), 'listening')).toBe('address-in-use')
  })

  it('udp: another program holds the port', async () => {
    const broker = createFakePortBroker()
    broker.occupy('udp', 5353)
    expect(await outcome(udpSocket(interfacesOf(broker), 5353).finishBind(), 'bound')).toBe('address-in-use')
    expect(broker.log).toEqual(['udp bind 5353', 'udp refused 5353'])
  })

  it('tcp: a listener dropped while the broker refused its port lets the next listen through to its own refusal', async () => {
    const broker = createFakePortBroker()
    broker.occupy('tcp', 4001)
    const interfaces = interfacesOf(broker)
    listener(interfaces, 4001)[Symbol.dispose]()
    expect(await outcome(listener(interfaces, 4001).finishListen(), 'listening')).toBe('address-in-use')
    expect(broker.log).toEqual(['tcp listen 4001', 'tcp refused 4001', 'tcp listen 4001', 'tcp refused 4001'])
  })
})
