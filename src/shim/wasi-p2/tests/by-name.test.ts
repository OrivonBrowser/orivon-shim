// What a program's address is reached by: the address it chose, and the name it came from only where the browser
// refuses the address for lack of a grant.

import { describe, expect, it, vi } from 'vitest'
import type { Datagram, UdpSocket as OrivonUdpSocket } from '../../../contracts/handles.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import { createFakeUdpSocket } from '../../tests/support/fake-udp-socket.js'
import { parseAddress, ResolvedNames, type IpAddress, type IpSocketAddress } from '../addresses.js'
import { DatagramNames, dialResolvedAddress } from '../by-name.js'
import { socketInterfaces } from '../sockets.js'
import type { UdpSocket } from '../udp.js'

const ip = (text: string): IpAddress => parseAddress(text) as IpAddress
const refusal = (): Error => Object.assign(new Error('no'), { code: 'denied' })

function remembering (entries: Array<[string, string]>): ResolvedNames {
  const names = new ResolvedNames()
  for (const [name, address] of entries) names.remember(name, ip(address))
  return names
}

/** A dial that reaches `answers[host]` and refuses every other host, as a browser with those grants does. */
function granted (answers: Record<string, string>): ReturnType<typeof vi.fn> & ((host: string) => Promise<ReturnType<typeof createFakeTcpSocket>['socket']>) {
  return vi.fn(async (host: string) => {
    const reached = answers[host]
    if (reached === undefined) throw refusal()
    return createFakeTcpSocket({ remoteAddress: reached }).socket
  }) as never
}

describe('a connect to an address', () => {
  it('asks for the address, whatever names were resolved to it', async () => {
    const dial = granted({ '192.0.2.7': '192.0.2.7', 'a.example': '198.51.100.1' })
    const socket = await dialResolvedAddress(remembering([['a.example', '192.0.2.7']]), ip('192.0.2.7'), dial)
    expect(socket.remoteAddress).toBe('192.0.2.7')
    expect(dial.mock.calls).toEqual([['192.0.2.7']])
  })

  it('goes by a name it came from where the address is refused', async () => {
    const dial = granted({ 'a.example': '192.0.2.7' })
    const socket = await dialResolvedAddress(remembering([['a.example', '192.0.2.7'], ['b.example', '192.0.2.7']]), ip('192.0.2.7'), dial)
    expect(socket.remoteAddress).toBe('192.0.2.7')
    expect(dial.mock.calls.map(([host]) => host)).toEqual(['192.0.2.7', 'b.example', 'a.example'])
  })

  it('takes another address of the only name that gave it, as a name of several answers', async () => {
    const names = remembering([['a.example', '192.0.2.7'], ['a.example', '192.0.2.8']])
    const socket = await dialResolvedAddress(names, ip('192.0.2.8'), granted({ 'a.example': '192.0.2.7' }))
    expect(socket.remoteAddress).toBe('192.0.2.7')
  })

  it.each<[string, Array<[string, string]>]>([
    ['the name did not answer', [['a.example', '192.0.2.7']]],
    ['one of two names that share it answered', [['a.example', '192.0.2.7'], ['a.example', '203.0.113.9'], ['b.example', '192.0.2.7']]]
  ])('closes and refuses a connection to an address %s', async (_what, entries) => {
    const dial = granted({ 'a.example': '203.0.113.9' })
    const closed: string[] = []
    await expect(dialResolvedAddress(remembering(entries), ip('192.0.2.7'), async (host) => {
      const socket = await dial(host)
      return { remoteAddress: socket.remoteAddress, close: async () => { closed.push(host) } }
    })).rejects.toMatchObject({ code: 'denied' })
    expect(closed).toEqual(['a.example'])
  })

  it('takes what a route that resolves the name itself reaches', async () => {
    const socket = await dialResolvedAddress(remembering([['a.example', '192.0.2.7']]), ip('192.0.2.7'), granted({ 'a.example': 'a.example' }))
    expect(socket.remoteAddress).toBe('a.example')
  })

  it('reports a failure of the address that is no refusal, asking for no name', async () => {
    const dial = vi.fn(async () => { throw Object.assign(new Error('gone'), { code: 'unreachable' }) })
    await expect(dialResolvedAddress(remembering([['a.example', '192.0.2.7']]), ip('192.0.2.7'), dial)).rejects.toMatchObject({ code: 'unreachable' })
    expect(dial).toHaveBeenCalledTimes(1)
  })

  it.each(['127.0.0.1', '0.0.0.0', '224.0.0.251', '255.255.255.255', '::1', 'ff02::1'])('never stands a name in for %s', (address) => {
    expect(remembering([['a.example', address]]).namesFor(ip(address))).toEqual([])
  })
})

const datagram = (address: string, byte: number): Datagram => ({ data: new Uint8Array([byte]), address, port: 53, family: 'IPv4' })

describe('a datagram to an address', () => {
  const named = (): DatagramNames => new DatagramNames(remembering([['a.example', '192.0.2.7']]))

  it('goes to the address until the browser refuses it, then what was sent goes again by the name', () => {
    const names = named()
    expect(names.addressed(datagram('192.0.2.7', 1)).address).toBe('192.0.2.7')
    expect(names.addressed(datagram('192.0.2.7', 2)).address).toBe('192.0.2.7')
    const asked = names.refused({ address: '192.0.2.7', port: 53, code: 'denied' })
    expect(asked).toEqual({ resend: [datagram('a.example', 1), datagram('a.example', 2)] })
    expect(names.refused({ address: '192.0.2.7', port: 53, code: 'denied' })).toEqual({ resend: [] })
    expect(names.addressed(datagram('192.0.2.7', 3)).address).toBe('a.example')
  })

  it('reports a refused name, and a refused address no name gave, as the address the program named', () => {
    const names = named()
    names.addressed(datagram('192.0.2.7', 1))
    names.refused({ address: '192.0.2.7', port: 53, code: 'denied' })
    expect(names.refused({ address: 'a.example', port: 53, code: 'denied' })).toEqual({ report: { address: '192.0.2.7', port: 53, code: 'denied' } })
    expect(names.refused({ address: '203.0.113.1', port: 53, code: 'denied' })).toEqual({ report: { address: '203.0.113.1', port: 53, code: 'denied' } })
  })

  it('knows a reply from another address of the name as the address the program sends to', () => {
    const names = new DatagramNames(remembering([['a.example', '192.0.2.7'], ['a.example', '192.0.2.8']]))
    expect(names.sender('192.0.2.7', 53)).toBe('192.0.2.7')
    names.addressed(datagram('192.0.2.8', 1))
    names.refused({ address: '192.0.2.8', port: 53, code: 'denied' })
    expect(names.sender('192.0.2.7', 53)).toBe('192.0.2.8')
    expect(names.sender('192.0.2.7', 54)).toBe('192.0.2.7')
    expect(names.sender('203.0.113.1', 53)).toBe('203.0.113.1')
  })

  it('is sent again by name over a connected wasi:sockets stream, and its reply is heard', async () => {
    const fake = createFakeUdpSocket({ localPort: 5353 })
    const interfaces = socketInterfaces({
      udpBind: async () => fake.socket as OrivonUdpSocket,
      lookup: async () => [{ address: '192.0.2.7', family: 'IPv4' as const }, { address: '192.0.2.8', family: 'IPv4' as const }]
    } as never)
    const resolve = (interfaces['wasi:sockets/ip-name-lookup']?.resolveAddresses) as (network: unknown, name: string) => { subscribe: () => { block: () => Promise<void> } }
    await resolve({}, 'a.example').subscribe().block()
    const create = interfaces['wasi:sockets/udp-create-socket']?.createUdpSocket as (family: string) => UdpSocket
    const socket = create('ipv4')
    socket.startBind({}, { tag: 'ipv4', val: { port: 5353, address: [0, 0, 0, 0] } })
    await socket.finishBind()
    const remote: IpSocketAddress = { tag: 'ipv4', val: { port: 53, address: [192, 0, 2, 8] } }
    const [incoming, outgoing] = socket.stream(remote)
    outgoing.send([{ data: new Uint8Array([7]) }])
    fake.refuse({ address: '192.0.2.8', port: 53, code: 'denied' })
    await vi.waitFor(() => { expect(fake.sent.map((each) => each.address)).toEqual(['192.0.2.8', 'a.example']) })
    fake.deliver(datagram('192.0.2.7', 9))
    await incoming.subscribe().block()
    expect(incoming.receive(1n)).toEqual([{ data: new Uint8Array([9]), remoteAddress: remote }])
  })
})
