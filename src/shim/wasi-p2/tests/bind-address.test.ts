// A bind to one address opens that address and no other, or is refused.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TcpServer, UdpSocket as OrivonUdpSocket } from '../../../contracts/handles.js'
import { createFakeTcpServer } from '../../tests/support/fake-tcp-server.js'
import { createFakeUdpSocket } from '../../tests/support/fake-udp-socket.js'
import type { IpSocketAddress } from '../addresses.js'
import { socketInterfaces } from '../sockets.js'
import type { TcpSocket } from '../tcp.js'
import type { UdpSocket } from '../udp.js'

const at = (a: number, b: number, c: number, d: number): IpSocketAddress => ({ tag: 'ipv4', val: { port: 4000, address: [a, b, c, d] } })

/** A page whose browser takes a chosen address, where `chosen`. */
function page (chosen: boolean): void {
  vi.stubGlobal('orivon', chosen ? { app: { undeclaredResources: [] } } : {})
}

afterEach(() => { vi.unstubAllGlobals() })

/** What a listen and a UDP bind on `address` asked orivon.net for, the browser answering `opens` as the address opened. */
async function bind (address: IpSocketAddress, opens: (asked: { scope?: string, address?: string }) => string): Promise<{ asked: unknown[], tcp: TcpSocket, udp: UdpSocket, listening: Promise<void>, bound: Promise<void> }> {
  const asked: unknown[] = []
  const interfaces = socketInterfaces({
    listen: async (options: { scope?: string, address?: string }) => { asked.push(options); return createFakeTcpServer({ localAddress: opens(options), localPort: 4000 }).server as TcpServer },
    udpBind: async (options: { scope?: string, address?: string }) => { asked.push(options); return createFakeUdpSocket({ localAddress: opens(options), localPort: 4000 }).socket as OrivonUdpSocket }
  } as never)
  const tcp = (interfaces['wasi:sockets/tcp-create-socket']?.createTcpSocket as (family: string) => TcpSocket)('ipv4')
  tcp.startBind({}, address)
  tcp.finishBind()
  tcp.startListen()
  const listening = tcp.finishListen()
  listening.catch(() => {})
  const udp = (interfaces['wasi:sockets/udp-create-socket']?.createUdpSocket as (family: string) => UdpSocket)('ipv4')
  udp.startBind({}, address)
  const bound = udp.finishBind()
  bound.catch(() => {})
  await Promise.allSettled([listening, bound])
  return { asked, tcp, udp, listening, bound }
}

const asAsked = (options: { scope?: string, address?: string }): string => options.address ?? (options.scope === 'local' ? '127.0.0.1' : '0.0.0.0')

describe('a bind to one address', () => {
  it('asks for that address, on a listener and on a datagram socket', async () => {
    page(true)
    const { asked, tcp, udp, listening, bound } = await bind(at(192, 168, 1, 5), asAsked)
    await listening
    await bound
    expect(asked).toEqual([{ port: 4000, scope: 'network', address: '192.168.1.5' }, { port: 4000, scope: 'network', address: '192.168.1.5' }])
    expect(tcp.localAddress()).toEqual(at(192, 168, 1, 5))
    expect(udp.localAddress()).toEqual(at(192, 168, 1, 5))
  })

  it('is refused where the browser opened another address', async () => {
    page(true)
    const { listening, bound } = await bind(at(192, 168, 1, 5), () => '0.0.0.0')
    await expect(listening).rejects.toBe('address-not-bindable')
    await expect(bound).rejects.toBe('address-not-bindable')
  })

  it('is refused, with nothing opened, where the browser takes no chosen address', async () => {
    page(false)
    const { asked, listening, bound } = await bind(at(192, 168, 1, 5), asAsked)
    await expect(listening).rejects.toBe('address-not-bindable')
    await expect(bound).rejects.toBe('address-not-bindable')
    expect(asked).toEqual([])
  })

  it.each<[string, IpSocketAddress, string]>([
    ['loopback', at(127, 0, 0, 1), 'local'],
    ['another loopback address', at(127, 0, 0, 2), 'local'],
    ['every interface', at(0, 0, 0, 0), 'network']
  ])('still opens %s in a browser that takes no chosen address', async (_name, address, scope) => {
    page(false)
    const { asked, listening, bound } = await bind(address, asAsked)
    await listening
    await bound
    expect(asked).toEqual([{ port: 4000, scope }, { port: 4000, scope }])
  })
})
