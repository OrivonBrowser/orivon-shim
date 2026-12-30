// The kernel's name server at 127.0.0.53: what it makes of a query, and of an answer too big for a datagram, one that
// never comes and a browser without a resolver.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { dnsMessage, dnsSource } from '../kernel/browser-members.js'
import { readQuery, replyFrom } from '../kernel/dns/message.js'
import { NAME_SERVER, serveNames } from '../kernel/dns/server.js'
import { FamilyNet } from '../kernel/sockets/family.js'
import { LinkEnd, streamsOf } from '../kernel/sockets/link.js'
import type { Listener } from '../kernel/sockets/tcp.js'
import type { Reachable } from '../kernel/sockets/udp.js'
import { fakeResolve } from './support/fake-dns.js'

const name = (value: string): number[] => [...value.split('.').flatMap((l) => [l.length, ...new TextEncoder().encode(l)]), 0]

/** A query of number 0x1234 with recursion wanted; `edns` is the client's buffer, where it speaks EDNS. */
function query (asked: string, type: number, edns?: number): Uint8Array {
  return Uint8Array.from([0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, edns === undefined ? 0 : 1, ...name(asked), 0, type, 0, 1,
    ...(edns === undefined ? [] : [0, 0, 41, edns >> 8, edns & 0xff, 0, 0, 0, 0, 0, 0])])
}

const net = (resolve: unknown): FamilyNet => new FamilyNet({ resolve } as unknown as SocketNet)

/** Sends a datagram to the server as the family's socket at `from` would, and answers what comes back. */
async function ask (family: FamilyNet, bytes: Uint8Array): Promise<Uint8Array> {
  const server = family.find<Reachable>('udp', NAME_SERVER)!
  const from = { address: NAME_SERVER.address, port: 40_000 }
  let withdraw = (): void => {}
  const reply = await new Promise<Uint8Array>((resolve) => {
    withdraw = family.offer({ protocol: 'udp', local: from, owner: resolve, reusePort: false, onlyV6: false, deliver: resolve } as unknown as Reachable)
    server.deliver(bytes, from, { at: 0 })
  })
  withdraw()
  return reply
}

const flags = (reply: Uint8Array): { rcode: number, truncated: boolean, answers: number, extra: number } => ({
  rcode: reply[3]! & 15, truncated: (reply[2]! & 2) !== 0, answers: (reply[6]! << 8) | reply[7]!, extra: (reply[10]! << 8) | reply[11]!
})

async function served (resolve: unknown = fakeResolve): Promise<FamilyNet> {
  const family = net(resolve)
  serveNames(family)
  await dnsSource(family.net)
  return family
}

describe('the name server', () => {
  afterEach(() => { vi.useRealTimers() })

  it('answers with the records of resolve, under the number of the query', async () => {
    const reply = await ask(await served(), query('records.test', 15))
    expect([reply[0], reply[1], reply[2]! & 0x81]).toEqual([0x12, 0x34, 0x81])
    expect(flags(reply)).toEqual({ rcode: 0, truncated: false, answers: 2, extra: 0 })
  })

  it('adds EDNS for a client that speaks it, and only then', async () => {
    const family = await served()
    expect(flags(await ask(family, query('records.test', 16, 1232))).extra).toBe(1)
    expect(flags(await ask(family, query('records.test', 16))).extra).toBe(0)
  })

  it('truncates what a datagram cannot hold, to the size the client says it takes', async () => {
    const family = await served()
    expect(flags(await ask(family, query('big.records.test', 16)))).toMatchObject({ truncated: true, answers: 0 })
    expect(flags(await ask(family, query('big.records.test', 16, 4096)))).toMatchObject({ truncated: false, answers: 20 })
  })

  it('says a name does not exist as the answer does', async () => {
    expect(flags(await ask(await served(), query('nx.test', 1))).rcode).toBe(3)
  })

  it('answers SERVFAIL where there is no answer, or it does not come', async () => {
    const family = await served()
    expect(flags(await ask(family, query('down.test', 1))).rcode).toBe(2)
    vi.useFakeTimers()
    const pending = ask(family, query('slow.test', 1))
    await vi.advanceTimersByTimeAsync(5000)
    expect(flags(await pending).rcode).toBe(2)
  })

  it('refuses another operation and reads no answer as a query', async () => {
    const family = await served()
    const status = query('records.test', 1)
    status[2] = 0x10
    expect(flags(await ask(family, status)).rcode).toBe(4)
    const answer = dnsMessage('records.test', 1, [])!
    expect(readQuery(answer)).toBeUndefined()
  })

  it('serves TCP, each message behind its length', async () => {
    const family = await served()
    const listener = family.find<Listener>('tcp', NAME_SERVER)!
    const [client, server] = LinkEnd.pair({ address: NAME_SERVER.address, port: 40_000 }, NAME_SERVER)
    const { readable, writable } = streamsOf(client, family.budget)
    await listener.queue.offer(server, new AbortController().signal)
    const message = query('big.records.test', 16)
    const framed = Uint8Array.from([message.length >> 8, message.length & 0xff, ...message])
    const writer = writable.getWriter()
    void writer.write(framed.slice(0, 5)).then(async () => { await writer.write(framed.slice(5)) })
    const { value } = await readable.getReader().read()
    expect((value![0]! << 8) | value![1]!).toBe(value!.length - 2)
    expect(flags(value!.subarray(2))).toMatchObject({ truncated: false, answers: 20 })
  })

  it('is not there in a browser without a resolver', async () => {
    const without = new FamilyNet({} as unknown as SocketNet)
    serveNames(without)
    expect(without.find('udp', NAME_SERVER)).toBeUndefined()
    // A Worker's orivon.net answers every name, so the first answer is what says the page lacks it.
    const worker = await served(async () => { throw new TypeError('orivon has no method net.resolve') })
    expect(worker.find('udp', NAME_SERVER)).toBeUndefined()
    expect(await dnsSource(worker.net)).toBeUndefined()
  })

  it('gives way to a program of the family that takes the port', async () => {
    const family = await served()
    const mine = { protocol: 'udp', local: NAME_SERVER, owner: {}, reusePort: false, onlyV6: false } as const
    family.offer(mine)
    expect(family.find('udp', NAME_SERVER)).toBe(mine)
  })

  it('reads an answer that is not a message as a failure', () => {
    const asked = readQuery(query('records.test', 1))!
    expect(flags(replyFrom(asked, Uint8Array.of(1, 2, 3))).rcode).toBe(2)
  })

  it('writes the names of a record as their labels, escapes and all', () => {
    const data = Uint8Array.of(192, 0, 2, 7)
    const message = dnsMessage('a.test', 1, [{ name: 'x\\.y\\032z.test', type: 1, ttl: 70_000, data }])!
    expect([...message.subarray(0, 12)]).toEqual([0, 0, 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0])
    expect([...message.subarray(12 + 8 + 4)]).toEqual([5, ...new TextEncoder().encode('x.y z'), 4, ...new TextEncoder().encode('test'), 0,
      0, 1, 0, 1, 0, 1, 0x11, 0x70, 0, 4, 192, 0, 2, 7])
    expect(dnsMessage('a.test', 16, [{ name: 'a.test', type: 16, ttl: 1, data: new Uint8Array(70_000) }])).toBeUndefined()
  })
})

describe('an answer as large as a message can be', () => {
  it('gets no EDNS record that would make it larger', () => {
    const asked = readQuery(query('records.test', 16, 1232))!
    const answer = new Uint8Array(0xffff - 4)
    answer[5] = 0
    expect(replyFrom(asked, answer).length).toBe(answer.length)
  })
})
