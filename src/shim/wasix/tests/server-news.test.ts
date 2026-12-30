// What whoever started a family hears of its TCP servers (../kernel/sockets/server-news.ts): one word for each place that is
// listened on, however many sockets share it.

import { describe, expect, it, vi } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { Budget } from '../kernel/budget.js'
import { E } from '../kernel/errno.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { Option } from '../kernel/sockets/options.js'
import type { NetNews } from '../kernel/sockets/server-news.js'
import { TcpSocket } from '../kernel/sockets/tcp.js'
import { UdpSocket } from '../kernel/sockets/udp.js'
import { errnoOf, testCall } from './support/kernel-call.js'

const call = testCall()
const refusing = (code: string, platformCode?: string) => async (): Promise<never> => { throw Object.assign(new Error(code), { code, platformCode }) }
const net = (listen: unknown, connect: unknown = refusing('unreachable')): SocketNet => ({ listen, connect, udpBind: refusing('denied'), lookup: async () => [{ address: '198.51.100.7', family: 'IPv4' }] }) as unknown as SocketNet
const opens = async ({ port }: { port: number }): Promise<unknown> => ({ connections: new ReadableStream(), localAddress: '127.0.0.1', localPort: port, close: async () => {} })

function family (of: SocketNet): { family: FamilyNet, news: NetNews[] } {
  const news: NetNews[] = []
  return { family: new FamilyNet(of, new Budget(), (each) => { news.push(each) }), news }
}

async function bound (of: FamilyNet, port: number, val: readonly number[] = [127, 0, 0, 1], shared = false): Promise<TcpSocket> {
  const socket = new TcpSocket(of, val.length === 8 ? 6 : 4)
  if (shared) socket.setFlag(Option.REUSE_PORT, true)
  await socket.bind(call, { address: { tag: val.length === 8 ? 'ipv6' : 'ipv4', val }, port } as never)
  return socket
}

describe('news of a server', () => {
  it('comes once for the sockets that share a port, and its end with the last of them', async () => {
    const { family: of, news } = family(net(opens))
    const [first, second] = [await bound(of, 8080, [127, 0, 0, 1], true), await bound(of, 8080, [127, 0, 0, 1], true)]
    await first.listen(call, 1)
    await second.listen(call, 1)
    const at = { address: '127.0.0.1', port: 8080, family: 'IPv4', outside: true }
    expect(news).toEqual([{ event: 'listening', at }])
    first.release()
    expect(news).toHaveLength(1)
    second.shutdown(true, true)
    second.release()
    expect(news).toEqual([{ event: 'listening', at }, { event: 'unlistening', at }])
  })

  it('says of one the site may not open that only the family reaches it', async () => {
    const { family: of, news } = family(net(refusing('denied')))
    const server = await bound(of, 8081, [0, 0, 0, 0, 0, 0, 0, 1])
    await server.listen(call, 1)
    expect(news).toEqual([
      { event: 'refused', what: { syscall: 'listen', address: '::1', port: 8081, code: 'EACCES' } },
      { event: 'listening', at: { address: '::1', port: 8081, family: 'IPv6', outside: false } }
    ])
    server.release()
  })

  it('tells the developer once what to ask for, where a program may not listen or bind on every address', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { family: of } = family(net(refusing('denied')))
      for (let i = 0; i < 2; i++) {
        const server = await bound(of, 8083, [0, 0, 0, 0])
        expect(await errnoOf(async () => { await server.listen(call, 1) })).toBe(E.ACCES)
        server.release()
      }
      const datagrams = new UdpSocket(of, 4)
      expect(await errnoOf(async () => { await datagrams.bind(call, { address: { tag: 'ipv4', val: [0, 0, 0, 0] }, port: 5353 }) })).toBe(E.ACCES)
      const said = warn.mock.calls.map(([line]) => String(line))
      expect(said).toHaveLength(2)
      expect(said[0]).toMatch(/tcp\.listen 0\.0\.0\.0:8083 refused, EACCES: the manifest needs capabilities\.net\.tcp\.listen\.network/)
      expect(said[1]).toMatch(/udp\.bind 0\.0\.0\.0:5353 .*capabilities\.net\.udp\.bind\.network/)
    } finally { warn.mockRestore() }
  })

  it('says that another program has the port, and nothing where a call only went wrong', async () => {
    const { family: of, news } = family(net(refusing('limit', 'EADDRINUSE')))
    const server = await bound(of, 8082)
    expect(await errnoOf(async () => { await server.listen(call, 1) })).toBe(E.ADDRINUSE)
    expect(news).toEqual([{ event: 'refused', what: { syscall: 'listen', address: '127.0.0.1', port: 8082, code: 'EADDRINUSE' } }])
    const client = new TcpSocket(of, 4)
    expect(await errnoOf(async () => { await client.connect(call, { address: { tag: 'ipv4', val: [198, 51, 100, 7] }, port: 443 }) })).toBe(E.HOSTUNREACH)
    expect(news).toHaveLength(1)
  })

  it('names what the program asked for in a refused connect', async () => {
    const { family: of, news } = family(net(opens, refusing('denied')))
    of.names.remember('api.example.com', { tag: 'ipv4', val: [198, 51, 100, 7] })
    const client = new TcpSocket(of, 4)
    expect(await errnoOf(async () => { await client.connect(call, { address: { tag: 'ipv4', val: [198, 51, 100, 7] }, port: 443 }) })).toBe(E.ACCES)
    expect(news).toEqual([{ event: 'refused', what: { syscall: 'connect', address: 'api.example.com', port: 443, code: 'EACCES' } }])
  })
})
