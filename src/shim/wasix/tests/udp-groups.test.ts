// What the sockets of a family ask of the one socket outside for groups and broadcasts: each group joined once
// however many hold it, left with the last, and what goes to many sent once and heard inside by every member.

import { describe, expect, it, vi } from 'vitest'
import type { Datagram, SendRefusal } from '../../../contracts/handles.js'
import type { SocketNet, IpAddress } from '../../wasi-p2/addresses.js'
import { E } from '../kernel/errno.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { Option } from '../kernel/sockets/options.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import type { Call } from '../kernel/types.js'

const call = {} as Call
const ip = (a: number, b: number, c: number, d: number): IpAddress => ({ tag: 'ipv4', val: [a, b, c, d] })
const GROUP = ip(239, 1, 2, 3)

/** orivon.net with one UDP socket of the newer members, which keeps what it was asked. */
function fake (members = true, six = true): { net: SocketNet, asked: string[], sent: Array<Datagram & { ttl?: number }>, hear: (data: string) => void, refuse: (code: string) => void } {
  const asked: string[] = []
  const sent: Array<Datagram & { ttl?: number }> = []
  const inbound = new Map<number, ReadableStreamDefaultController<Datagram>>()
  let refusals!: ReadableStreamDefaultController<SendRefusal>
  const net = {
    udpBind: async (options: { port: number, reuseAddress?: boolean, scope: string, family?: string }) => {
      asked.push(`bind ${options.port} ${options.scope}${options.reuseAddress === true ? ' reuse' : ''}`)
      const port = options.port || 40_001
      return {
        localPort: port,
        localAddress: six && options.family !== undefined ? '::' : '0.0.0.0',
        readable: new ReadableStream<Datagram>({ start (c) { inbound.set(port, c) } }),
        refusals: new ReadableStream<SendRefusal>({ start (c) { refusals = c } }),
        writable: new WritableStream<Datagram & { ttl?: number }>({ write: (datagram) => { asked.push(`send ${new TextDecoder().decode(datagram.data)}`); sent.push(datagram) } }),
        close: async () => { asked.push('close') },
        ...(members
          ? {
              joinGroup: async (group: string, options?: { address?: string }) => { asked.push(`join ${group}${options?.address === undefined ? '' : ` on ${options.address}`}`) },
              leaveGroup: async (group: string) => { asked.push(`leave ${group}`) },
              setMulticastInterface: async (address: string) => { asked.push(`card ${address}`) },
              setMulticastLoopback: async (on: boolean) => { asked.push(`loop ${String(on)}`) }
            }
          : {})
      }
    }
  }
  const hear = (data: string): void => { inbound.get(5353)!.enqueue({ data: new TextEncoder().encode(data), address: '10.0.0.9', port: 5000, family: 'IPv4' }) }
  const refuse = (code: string): void => { refusals.enqueue({ address: '239.1.2.3', port: 5353, code: code as SendRefusal['code'] }) }
  return { net: net as unknown as SocketNet, asked, sent, hear, refuse }
}

async function bound (family: FamilyNet, port = 5353): Promise<UdpSocket> {
  const socket = new UdpSocket(family, 4)
  socket.setFlag(Option.REUSE_ADDR, true)
  await socket.bind(call, { address: ip(0, 0, 0, 0), port })
  return socket
}

const turn = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 5) }) }

describe('a multicast group', () => {
  it('is joined once outside for two sockets of one port, and left with the last', async () => {
    const { net, asked } = fake()
    const family = new FamilyNet(net)
    const first = await bound(family)
    const second = await bound(family)
    await first.membership({ what: 'join', group: GROUP })
    await second.membership({ what: 'join', group: GROUP })
    await first.membership({ what: 'leave', group: GROUP })
    expect(asked.filter((a) => a.startsWith('join') || a.startsWith('leave'))).toEqual(['join 239.1.2.3'])
    await second.membership({ what: 'leave', group: GROUP })
    expect(asked.at(-1)).toBe('leave 239.1.2.3')
  })

  it('is joined once outside by sockets that join at the same time, and again after a leave under way', async () => {
    const { net, asked } = fake()
    const held = new Set<string>()
    const { udpBind } = net
    // As a computer answers: a socket that holds the group already may not join it again.
    const strict = async (options: Parameters<typeof udpBind>[0]): Promise<unknown> => {
      const handle = await udpBind(options) as unknown as { joinGroup: (group: string) => Promise<void>, leaveGroup: (group: string) => Promise<void> }
      return {
        ...handle,
        joinGroup: async (group: string) => { await turn(); if (held.has(group)) throw Object.assign(new Error('in use'), { code: 'unavailable' }); held.add(group); await handle.joinGroup(group) },
        leaveGroup: async (group: string) => { await turn(); held.delete(group); await handle.leaveGroup(group) }
      }
    }
    const family = new FamilyNet({ ...net, udpBind: strict } as unknown as SocketNet)
    const [first, second, third] = [await bound(family), await bound(family), await bound(family)]
    await Promise.all([first, second, third].map(async (socket) => { await socket.membership({ what: 'join', group: GROUP }) }))
    await Promise.all([first, second].map(async (socket) => { await socket.membership({ what: 'leave', group: GROUP }) }))
    await Promise.all([third.membership({ what: 'leave', group: GROUP }), first.membership({ what: 'join', group: GROUP })])
    expect(asked.filter((a) => a.startsWith('join') || a.startsWith('leave'))).toEqual(['join 239.1.2.3', 'leave 239.1.2.3', 'join 239.1.2.3'])
  })

  it('asks for a port others may share, and hands what arrives to each socket that joined', async () => {
    const { net, asked, hear } = fake()
    const family = new FamilyNet(net)
    const first = await bound(family)
    const second = await bound(family)
    expect(asked[0]).toBe('bind 5353 network reuse')
    await first.membership({ what: 'join', group: GROUP })
    await second.membership({ what: 'join', group: GROUP })
    hear('one')
    await turn()
    for (const socket of [first, second]) expect(socket.readiness().readable).toBe(true)
  })

  it.each(['denied', 'invalid'])('has the port alone where the browser answers %s to sharing it', async (code) => {
    const { net, asked } = fake()
    const { udpBind } = net
    const alone = async (options: Parameters<typeof udpBind>[0] & { reuseAddress?: boolean }): ReturnType<typeof udpBind> => {
      if (options.reuseAddress === true) throw Object.assign(new Error('not shared'), { code })
      return await udpBind(options)
    }
    await bound(new FamilyNet({ ...net, udpBind: alone } as unknown as SocketNet))
    expect(asked).toEqual(['bind 5353 network'])
  })

  it('keeps the socket outside open until the last of its port closes', async () => {
    const { net, asked } = fake()
    const family = new FamilyNet(net)
    const first = await bound(family)
    const second = await bound(family)
    first.release()
    await turn()
    expect(asked).not.toContain('close')
    second.release()
    await turn()
    expect(asked).toContain('close')
  })

  it('takes a datagram out with the hop limit set for groups, and hears it inside once', async () => {
    const { net, sent, hear } = fake()
    const family = new FamilyNet(net)
    const receiver = await bound(family)
    await receiver.membership({ what: 'join', group: GROUP })
    const sender = new UdpSocket(family, 4)
    sender.options.sizes.set(Option.MULTICAST_TTL_V4, 4n)
    await sender.send(call, new TextEncoder().encode('hello'), { to: { address: GROUP, port: 5353 } })
    await turn()
    expect(sent.map((d) => [d.address, d.port, d.ttl])).toEqual([['239.1.2.3', 5353, 4]])
    expect((await receiver.recv(call, 100, {})).data.length).toBe(5)
    expect(receiver.readiness().readable).toBe(false)
    hear('from another')
    await turn()
    expect(receiver.readiness().readable).toBe(true)
  })

  it('leaves on the card a socket chose, and is kept from other programs where it says so, asked of the browser once', async () => {
    const { net, asked } = fake()
    const family = new FamilyNet({ ...net, localAddresses: async () => [{ address: '10.0.0.5', family: 'IPv4' }, { address: '10.8.0.2', family: 'IPv4' }] } as unknown as SocketNet)
    const first = await bound(family)
    const second = await bound(family)
    const to = { to: { address: GROUP, port: 5353 } }
    const send = async (socket: UdpSocket, text: string): Promise<void> => { await socket.send(call, new TextEncoder().encode(text), to) }
    await send(first, 'a')
    first.options.kept.set('0:32', new Uint8Array([10, 8, 0, 2]))
    first.setFlag(Option.MULTICAST_LOOP_V4, false)
    await send(first, 'b')
    await send(first, 'c')
    // It chose nothing, and the browser's socket is the same one.
    await send(second, 'd')
    await turn()
    expect(asked.slice(1)).toEqual(['send a', 'card 10.8.0.2', 'loop false', 'send b', 'send c', 'card 10.0.0.5', 'loop true', 'send d'])
  })

  it.each([
    ['limit', 0, undefined],
    ['unreachable', E.HOSTUNREACH, undefined],
    ['denied', E.ACCES, E.ACCES]
  ])('refused one datagram for %s, takes the next unless the site may not send there', async (code, waiting, next) => {
    const { net, sent, refuse } = fake()
    const socket = await bound(new FamilyNet(net))
    const errno = async (): Promise<number | undefined> => {
      try { await socket.send(call, new Uint8Array(1), { to: { address: GROUP, port: 5353 } }) } catch (error) { return (error as { errno: number }).errno }
      return undefined
    }
    expect(await errno()).toBeUndefined()
    await turn()
    refuse(code)
    await turn()
    expect(socket.readiness().error).toBe(waiting)
    expect(await errno()).toBe(next)
    await turn()
    expect(sent).toHaveLength(next === undefined ? 2 : 1)
  })

  it('sends again to a destination that was refused a while ago, which the person may have allowed since', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { net, sent, refuse } = fake()
      const socket = await bound(new FamilyNet(net))
      const send = async (): Promise<void> => { await socket.send(call, new Uint8Array(1), { to: { address: GROUP, port: 5353 } }) }
      await send()
      await turn()
      refuse('denied')
      await turn()
      await expect(send()).rejects.toMatchObject({ errno: E.ACCES })
      vi.setSystemTime(Date.now() + 1000)
      await send()
      await turn()
      expect(sent).toHaveLength(2)
    } finally { vi.useRealTimers() }
  })

  it('goes out as before in a browser that chooses no card', async () => {
    const { net, sent } = fake(false)
    const family = new FamilyNet({ ...net, localAddresses: async () => [{ address: '10.8.0.2', family: 'IPv4' }] } as unknown as SocketNet)
    const socket = await bound(family)
    socket.options.kept.set('0:32', new Uint8Array([10, 8, 0, 2]))
    await socket.send(call, new TextEncoder().encode('a'), { to: { address: GROUP, port: 5353 } })
    await turn()
    expect(sent.map(({ address }) => address)).toEqual(['239.1.2.3'])
  })

  it('keeps a datagram of hop limit 0 on this computer', async () => {
    const { net, sent } = fake()
    const family = new FamilyNet(net)
    const sender = new UdpSocket(family, 4)
    sender.options.sizes.set(Option.MULTICAST_TTL_V4, 0n)
    await sender.send(call, Uint8Array.of(1), { to: { address: GROUP, port: 5353 } })
    expect(sent).toEqual([])
  })

  it('is heard by the card it was sent by, once a socket joined it there', async () => {
    const family = new FamilyNet({ ...fake().net, localAddresses: async () => [{ address: '10.0.0.5', family: 'IPv4' }] } as unknown as SocketNet)
    const [onLoopback, onDefault, none, joinedAlone] = [await bound(family), await bound(family), await bound(family), await bound(family)]
    joinedAlone.options.kept.set('0:49', 0)
    const sender = new UdpSocket(family, 4)
    const [byDefault, byLoopback] = [new Uint8Array(4), new Uint8Array([127, 0, 0, 1])]
    const heardOf = async (card: Uint8Array): Promise<boolean[]> => {
      sender.options.kept.set('0:32', card)
      await sender.send(call, Uint8Array.of(1), { to: { address: GROUP, port: 5353 } })
      return await Promise.all([onLoopback, onDefault, none, joinedAlone].map(async (socket) => {
        const heard = socket.readiness().readable
        if (heard) await socket.recv(call, 10, {})
        return heard
      }))
    }
    // What the same sockets hear on Linux.
    await onLoopback.membership({ what: 'join', group: GROUP, on: ip(127, 0, 0, 1) })
    expect(await heardOf(byDefault)).toEqual([false, false, false, false])
    expect(await heardOf(byLoopback)).toEqual([true, true, true, false])
    await onDefault.membership({ what: 'join', group: GROUP })
    expect(await heardOf(byDefault)).toEqual([true, true, true, false])
    await joinedAlone.membership({ what: 'join', group: GROUP, on: ip(127, 0, 0, 1) })
    expect(await heardOf(byDefault)).toEqual([true, true, true, false])
    expect(await heardOf(byLoopback)).toEqual([true, true, true, true])
  })

  it('needs no grant on the loopback card', async () => {
    const { net, asked } = fake(false)
    const family = new FamilyNet(net)
    const socket = await bound(family)
    await socket.membership({ what: 'join', group: GROUP, on: ip(127, 0, 0, 1) })
    expect(asked.filter((a) => a.startsWith('join'))).toEqual([])
    await expect(socket.membership({ what: 'join', group: ip(239, 9, 9, 9) })).rejects.toThrow()
  })
})

describe('an IPv6 group', () => {
  it('is heard inside the family on the loopback card, and needs the card asked of the browser elsewhere', async () => {
    const family = new FamilyNet(fake(false).net)
    const group: IpAddress = { tag: 'ipv6', val: [0xff02, 0, 0, 0, 0, 0, 0, 0x114] }
    const any: IpAddress = { tag: 'ipv6', val: [0, 0, 0, 0, 0, 0, 0, 0] }
    const receiver = new UdpSocket(family, 6)
    await receiver.bind(call, { address: any, port: 4100 })
    await receiver.membership({ what: 'join', group, index: 1 })
    const sender = new UdpSocket(family, 6)
    await sender.send(call, Uint8Array.of(7), { to: { address: group, port: 4100 } })
    expect((await receiver.recv(call, 10, {})).data).toEqual(Uint8Array.of(7))
    await expect(receiver.membership({ what: 'join', group, index: 0 })).rejects.toThrow()
  })

  it('is joined outside on a socket that speaks IPv6, before it has a port too', async () => {
    const group: IpAddress = { tag: 'ipv6', val: [0xff02, 0, 0, 0, 0, 0, 0, 0xfb] }
    const { net, asked } = fake()
    const socket = new UdpSocket(new FamilyNet(net), 6)
    await socket.membership({ what: 'join', group })
    await socket.bind(call, { address: { tag: 'ipv6', val: [0, 0, 0, 0, 0, 0, 0, 0] }, port: 5353 })
    expect(asked.filter((a) => a.startsWith('join'))).toEqual(['join ff02:0:0:0:0:0:0:fb', 'join ff02:0:0:0:0:0:0:fb'])
    await socket.membership({ what: 'leave', group })
    expect(asked.at(-1)).toBe('leave ff02:0:0:0:0:0:0:fb')
  })

  it('cannot be joined before the port on a browser that opens IPv4 alone', async () => {
    const socket = new UdpSocket(new FamilyNet(fake(true, false).net), 6)
    await expect(socket.membership({ what: 'join', group: { tag: 'ipv6', val: [0xff02, 0, 0, 0, 0, 0, 0, 0xfb] } })).rejects.toThrow()
  })
})

describe('a broadcast', () => {
  it('is refused without SO_BROADCAST', async () => {
    const { net, sent } = fake()
    const socket = await bound(new FamilyNet(net), 4000)
    const to = { address: ip(255, 255, 255, 255), port: 4000 }
    await expect(socket.send(call, Uint8Array.of(1), { to })).rejects.toThrow()
    socket.setFlag(Option.BROADCAST, true)
    await socket.send(call, Uint8Array.of(1), { to })
    await turn()
    expect(sent.map((d) => d.address)).toEqual(['255.255.255.255'])
  })
})
