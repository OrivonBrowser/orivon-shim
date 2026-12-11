// A broker's table of held ports, for the tests of a listen or bind that follows a close. As the broker does, it
// holds a port from the moment a request for it arrives until the close of the handle that got it is answered,
// refuses a request for a port it holds as it refuses one another program holds (`limit` with `EADDRINUSE`), and
// answers every call a turn later, as an answer over IPC comes. TCP and UDP each have one table, by port alone: a
// loopback and an every-interface bind on one port refuse each other. Under tests/support/, so vitest.config.ts's
// `include` never picks it up as a test.

import type { TcpServer, UdpSocket } from '../../../contracts/handles.js'
import type { BindScope } from '../../../contracts/index.js'
import type { NetListenFn } from '../../net/server.js'
import type { UdpBindFn } from '../../net/dgram-socket.js'
import { createFakeTcpServer, type FakeTcpServer } from './fake-tcp-server.js'
import { createFakeUdpSocket, type FakeUdpSocket } from './fake-udp-socket.js'

type Kind = 'tcp' | 'udp'

export interface FakePortBroker {
  readonly listen: NetListenFn
  readonly udpBind: UdpBindFn
  /**
   * What reached the broker and what it answered, in order: `tcp listen 8080`, `tcp listening 8080`,
   * `tcp refused 8080`, `tcp close 8080`, `tcp released 8080` (and the same with `udp bind`, `udp bound`).
   */
  readonly log: string[]
  /** The listener that holds `port` now, to hand it a connection. */
  listener (port: number): FakeTcpServer | undefined
  /** The UDP socket that holds `port` now, to hand it a datagram. */
  udpSocket (port: number): FakeUdpSocket | undefined
  /** Another program takes `port`: every request for it is refused until `free`. */
  occupy (kind: Kind, port: number): void
  free (kind: Kind, port: number): void
}

const turn = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

function heldPort (): Error {
  return Object.assign(new Error('no free port in the granted range'), { name: 'OrivonError', code: 'limit', platformCode: 'EADDRINUSE' })
}

export function createFakePortBroker (): FakePortBroker {
  const log: string[] = []
  const holders = { tcp: new Map<number, unknown>(), udp: new Map<number, unknown>() }
  const outside = Symbol('another program')
  let picked = 50000

  /** Takes the port now, as the broker does when the request arrives, and answers a turn later. */
  function open<T extends TcpServer | UdpSocket> (kind: Kind, asked: number, scope: BindScope, make: (port: number) => { handle: T, fake: unknown }): Promise<T> {
    const port = asked === 0 ? picked++ : asked
    log.push(`${kind} ${kind === 'tcp' ? 'listen' : 'bind'} ${asked}`)
    const table = holders[kind]
    if (table.has(port)) {
      return turn().then(() => { log.push(`${kind} refused ${port}`); throw heldPort() })
    }
    const { handle, fake } = make(port)
    table.set(port, fake)
    let released: Promise<void> | undefined
    const close = async (): Promise<void> => {
      released ??= (async () => {
        log.push(`${kind} close ${port}`)
        await handle.close()
        await turn()
        if (table.get(port) === fake) table.delete(port)
        log.push(`${kind} released ${port}`)
      })()
      await released
    }
    const answered = { ...handle, close, localAddress: scope === 'local' ? '127.0.0.1' : '0.0.0.0', localPort: port }
    return turn().then(() => { log.push(`${kind} ${kind === 'tcp' ? 'listening' : 'bound'} ${port}`); return answered })
  }

  return {
    log,
    listen: async ({ port, scope }) => await open<TcpServer>('tcp', port, scope, (p) => {
      const fake = createFakeTcpServer({ localPort: p })
      return { handle: fake.server, fake }
    }),
    udpBind: async ({ port, scope }) => await open<UdpSocket>('udp', port, scope, (p) => {
      const fake = createFakeUdpSocket({ localPort: p })
      return { handle: fake.socket, fake }
    }),
    listener: (port) => {
      const fake = holders.tcp.get(port)
      return fake === undefined || fake === outside ? undefined : fake as FakeTcpServer
    },
    udpSocket: (port) => {
      const fake = holders.udp.get(port)
      return fake === undefined || fake === outside ? undefined : fake as FakeUdpSocket
    },
    occupy: (kind, port) => { holders[kind].set(port, outside) },
    free: (kind, port) => { if (holders[kind].get(port) === outside) holders[kind].delete(port) }
  }
}
