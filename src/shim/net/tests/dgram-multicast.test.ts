// Multicast, broadcast and shared ports over a browser that has them: the calls made, Node 24.11.1's errors (measured
// over loopback), the permission, the order of a call and the send after it, and `reuseAddress`. The stand-in carries
// datagrams between its own sockets, so no packet leaves the machine; a browser without the calls is what
// dgram-options.test.ts runs in.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { Datagram, UdpSocket } from '../../../contracts/handles.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const calls: unknown[][] = []
const binds: Array<Record<string, unknown>> = []
const members = new Map<string, Set<(datagram: Datagram) => void>>()

interface Setup { held?: boolean, addresses?: string[], join?: () => Promise<void>, refuseShare?: boolean }

function install ({ held = true, addresses = ['192.168.1.5'], join, refuseShare = false }: Setup = {}): void {
  const udpBind = async (options: Record<string, unknown>): Promise<UdpSocket> => {
    binds.push({ ...options })
    if (refuseShare && options.reuseAddress === true) throw Object.assign(new Error('no'), { name: 'OrivonError', code: 'denied' })
    let deliver!: (datagram: Datagram) => void
    const readable = new ReadableStream<Datagram>({ start: (controller) => { deliver = (datagram) => { controller.enqueue(datagram) } } })
    const port = Number(options.port) || 40000 + binds.length
    return {
      id: 'udp', closed: new Promise<void>(() => {}), datagramTtl: true, refusals: new ReadableStream(), droppedInbound: 0,
      localAddress: options.scope === 'local' ? '127.0.0.1' : '0.0.0.0', localPort: port,
      readable,
      writable: new WritableStream<Datagram>({
        write: (datagram) => {
          calls.push(['send', datagram.address, datagram.ttl])
          for (const member of members.get(datagram.address) ?? []) member({ data: datagram.data, address: '192.168.1.5', port, family: 'IPv4' })
        }
      }),
      close: async () => { calls.push(['close']) },
      joinGroup: async (group: string, how?: object) => {
        calls.push(['join', group, how])
        await join?.()
        members.set(group, (members.get(group) ?? new Set()).add(deliver))
      },
      leaveGroup: async (group: string, how?: object) => { calls.push(['leave', group, how]); members.get(group)?.delete(deliver) },
      setMulticastInterface: async (address: string) => { calls.push(['interface', address]) },
      setMulticastLoopback: async (on: boolean) => { calls.push(['loopback', on]) }
    } as unknown as UdpSocket
  }
  ;(globalThis as GlobalWithOrivon).orivon = {
    app: { undeclaredResources: {}, grants: async () => held ? [{ capability: 'udp.discovery' }] : [{ capability: 'udp.bind.network' }] },
    net: { udpBind, localAddresses: async () => addresses.map((address) => ({ address, family: 'IPv4' })) }
  } as unknown as Orivon
}

afterEach(() => {
  calls.length = 0
  binds.length = 0
  members.clear()
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

type Socket = import('../dgram-socket.js').Socket
const GROUP = '239.11.22.33'

async function bound (options: Record<string, unknown> = {}, port = 0, address?: string): Promise<Socket> {
  const dgram = await import('../dgram.js')
  const socket = dgram.createSocket({ type: 'udp4', ...options })
  await new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.bind(port, address, resolve) })
  return socket
}

const made = (): unknown[][] => calls.filter(([what]) => what !== 'send')
const settled = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

function thrown (run: () => unknown): unknown {
  try { run() } catch (error) { return (error as { code?: string }).code }
  return undefined
}

describe('multicast', () => {
  it('joins, hears what another socket sends to the group, and leaves', async () => {
    install()
    const listener = await bound()
    const sender = await bound()
    listener.addMembership(GROUP)
    const heard = new Promise<string>((resolve) => { listener.once('message', (message) => { resolve(String(message)) }) })
    await settled()
    sender.send('hello', 5000, GROUP)
    expect(await heard).toBe('hello')
    listener.dropMembership(GROUP)
    await settled()
    expect(made()).toEqual([['join', GROUP, {}], ['leave', GROUP, {}]])
  })

  it('names the interface and the source it is given, and leaves loopback to the system', async () => {
    install()
    const socket = await bound()
    socket.addMembership(GROUP, '192.168.1.5')
    socket.addMembership('239.11.22.34', '127.0.0.1')
    socket.addSourceSpecificMembership('192.168.1.9', '232.1.1.1')
    socket.setMulticastInterface('192.168.1.5')
    socket.setMulticastInterface('127.0.0.1')
    socket.setMulticastLoopback(false)
    await settled()
    expect(made()).toEqual([
      ['join', GROUP, { address: '192.168.1.5' }], ['join', '239.11.22.34', {}], ['join', '232.1.1.1', { source: '192.168.1.9' }],
      ['interface', '192.168.1.5'], ['loopback', false]
    ])
  })

  it('keeps the membership on a named interface when the one that named none is dropped', async () => {
    install()
    const socket = await bound()
    socket.addMembership(GROUP)
    socket.addMembership(GROUP, '192.168.1.5')
    socket.dropMembership(GROUP)
    await settled()
    expect(made().slice(2)).toEqual([['leave', GROUP, {}], ['join', GROUP, { address: '192.168.1.5' }]])
    socket.dropMembership(GROUP, '192.168.1.5')
    await settled()
    expect(made().slice(4)).toEqual([['leave', GROUP, {}]])
  })

  it('answers what Node answers for a call it would refuse', async () => {
    install()
    const socket = await bound()
    socket.addMembership(GROUP)
    expect(thrown(() => { socket.addMembership(GROUP) })).toBe('EADDRINUSE')
    expect(thrown(() => { socket.addMembership(GROUP, '10.99.99.99') })).toBe('ENODEV')
    expect(thrown(() => { socket.addMembership('10.0.0.1') })).toBe('EINVAL')
    expect(thrown(() => { socket.addMembership('ff02::1234') })).toBe('ENOPROTOOPT')
    expect(thrown(() => { socket.setMulticastInterface('10.99.99.99') })).toBe('EADDRNOTAVAIL')
    socket.dropMembership(GROUP)
    expect(thrown(() => { socket.dropMembership(GROUP) })).toBe('EADDRNOTAVAIL')
    socket.addSourceSpecificMembership('192.168.1.9', '232.1.1.1')
    expect(thrown(() => { socket.addSourceSpecificMembership('192.168.1.9', '232.1.1.1') })).toBe('EADDRNOTAVAIL')
    socket.dropSourceSpecificMembership('192.168.1.9', '232.1.1.1')
    expect(thrown(() => { socket.dropSourceSpecificMembership('192.168.1.9', '232.1.1.1') })).toBe('EINVAL')
    expect(thrown(() => { for (let n = 0; n < 40; n += 1) socket.addMembership(`239.1.1.${String(n)}`) })).toBe('ENOBUFS')
    await settled()
  })

  it.each([
    ['without the permission', { held: false }, undefined],
    ['on a loopback socket', {}, '127.0.0.1']
  ])('is EACCES %s, with nothing asked', async (_name, setup, address) => {
    install(setup)
    const socket = await bound({}, 0, address)
    expect(() => { socket.addMembership(GROUP) }).toThrow(expect.objectContaining({ code: 'EACCES', syscall: 'addMembership', orivonCode: 'denied' }) as Error)
    socket.setMulticastLoopback(true)
    await settled()
    expect(made()).toEqual([])
  })

  it('tells a join the browser refuses as an error where one is listened for, and forgets it', async () => {
    let fail = true
    install({ join: async () => { if (fail) throw Object.assign(new Error('proxy'), { name: 'OrivonError', code: 'denied' }) } })
    const socket = await bound()
    const error = new Promise((resolve) => { socket.once('error', resolve) })
    socket.addMembership(GROUP)
    expect(await error).toMatchObject({ code: 'EACCES', syscall: 'addMembership' })
    fail = false
    socket.addMembership(GROUP)
    socket.addMembership('239.11.22.35')
  })

  it('sends after the call made before it, and closes after the send', async () => {
    let answer!: () => void
    install({ join: async () => await new Promise<void>((resolve) => { answer = resolve }) })
    const socket = await bound()
    socket.addMembership(GROUP)
    socket.send('x', 5000, GROUP)
    // Its address is read a turn later, and a socket closed before that sends nothing, as Node's.
    await settled()
    socket.close()
    await settled()
    expect(calls.map(([what]) => what)).toEqual(['join'])
    answer()
    await settled()
    expect(calls.map(([what]) => what)).toEqual(['join', 'send', 'close'])
  })

  it('joins once bound when asked before the bind', async () => {
    install()
    const dgram = await import('../dgram.js')
    const socket = dgram.createSocket('udp4')
    socket.addMembership(GROUP)
    await new Promise<void>((resolve) => { socket.once('listening', () => { resolve() }) })
    await settled()
    expect(made()).toEqual([['join', GROUP, {}]])
  })

  it('gives a group datagram the multicast time to live, capped beyond the link', async () => {
    install()
    const socket = await bound()
    const send = async (address: string): Promise<void> => { await new Promise<void>((resolve) => { socket.send('x', 5000, address, () => { resolve() }) }) }
    await send(GROUP)
    socket.setMulticastTTL(255)
    socket.setTTL(3)
    await send(GROUP)
    await send('224.0.0.251')
    await send('192.168.1.9')
    expect(calls.map(([, , ttl]) => ttl)).toEqual([undefined, 4, 255, 3])
  })

  it('refuses the broadcast address until setBroadcast, as Node does', async () => {
    install()
    const socket = await bound()
    const send = async (): Promise<unknown> => await new Promise((resolve) => { socket.send('x', 9, '255.255.255.255', (error: unknown) => { resolve((error as { code?: string } | null)?.code) }) })
    expect(await send()).toBe('EACCES')
    socket.setBroadcast(true)
    expect(await send()).toBeUndefined()
  })
})

describe('reuseAddr and reusePort', () => {
  it.each([{ reuseAddr: true }, { reusePort: true }])('%o shares a discovery port', async (options) => {
    install()
    await bound(options, 5353)
    expect(binds).toEqual([{ port: 5353, scope: 'network', reuseAddress: true }])
  })

  it('binds as before on any other port', async () => {
    install()
    await bound({ reuseAddr: true }, 9000)
    expect(binds).toEqual([{ port: 9000, scope: 'network' }])
  })

  it('binds as before where sharing is refused', async () => {
    install({ refuseShare: true })
    await bound({ reuseAddr: true }, 1900)
    expect(binds).toEqual([{ port: 1900, scope: 'network', reuseAddress: true }, { port: 1900, scope: 'network' }])
  })
})
