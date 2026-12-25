// A UDP socket the page owns and a Worker uses: what crosses between them, in which order, how much at once, and how it ends.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Datagram, UdpSocket } from '../../../contracts/handles.js'
import { type Batch, type Carried, eachDatagram, fits, Packer } from '../datagram-batch.js'
import { createOrivonClient } from '../orivon-client.js'
import { type OrivonServer, serveOrivon } from '../orivon-server.js'
import { parentOf } from '../parent.js'

const IN_WINDOW = 256
const OUT_WINDOW = 64

let server: OrivonServer | undefined
let channel: MessageChannel | undefined

afterEach(async () => {
  await server?.dispose()
  channel?.port2.close()
  server = undefined
})

const turn = async (ms = 5): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }
const datagram = (number: number, over: Partial<Carried> = {}): Carried => ({ data: new Uint8Array([number >> 8, number & 255]), address: '10.0.0.9', port: 1234, family: 'IPv4', ...over })
const numberOf = ({ data }: Datagram): number => data[0]! << 8 | data[1]!
const upTo = (count: number): number[] => Array.from({ length: count }, (_, i) => i)

interface Bound {
  readonly remote: UdpSocket
  /** A datagram for the page; false when the page's own queue is full, which is where the browser would drop it. */
  readonly arrives: (datagram: Datagram) => boolean
  readonly endReading: (error?: Error) => void
  readonly failWriting: (error: Error) => void
  readonly made: Array<Carried | string>
}

/** The page's socket as the browser builds it, `take` being how it takes one datagram, and the Worker's end of it. */
async function bound (take: (datagram: Carried) => Promise<void> | void = () => {}): Promise<Bound> {
  const made: Array<Carried | string> = []
  let reading!: ReadableStreamDefaultController<Datagram>
  let writing!: WritableStreamDefaultController
  let settle: () => void = () => {}
  const socket = {
    id: 'u',
    localAddress: '0.0.0.0',
    localPort: 6881,
    droppedInbound: 0,
    droppedOutbound: 0,
    closed: new Promise<void>((resolve) => { settle = resolve }),
    readable: new ReadableStream<Datagram>({ start: (controller) => { reading = controller }, cancel: () => { made.push('cancelled') } }, new CountQueuingStrategy({ highWaterMark: IN_WINDOW })),
    writable: new WritableStream<Carried>({
      start: (controller) => { writing = controller },
      write: async (each) => { await take(each); made.push({ ...each, data: each.data.slice() }) },
      close: () => { made.push('ended') },
      abort: () => { made.push('aborted') }
    }, new CountQueuingStrategy({ highWaterMark: OUT_WINDOW })),
    refusals: new ReadableStream(),
    close: async () => {
      made.push('closed')
      try { reading.close() } catch {}
      writing.error(Object.assign(new Error('closed'), { code: 'closed' }))
      settle()
    }
  }
  channel = new MessageChannel()
  server = serveOrivon(channel.port1, { net: { udpBind: async () => socket } })
  const client = createOrivonClient(channel.port2) as unknown as { net: { udpBind: (options: object) => Promise<UdpSocket> } }
  return {
    remote: await client.net.udpBind({ port: 0 }),
    arrives: (each) => {
      if ((reading.desiredSize ?? 0) <= 0) return false
      reading.enqueue(each)
      return true
    },
    endReading: (error) => { if (error === undefined) reading.close(); else reading.error(error) },
    failWriting: (error) => { writing.error(error) },
    made
  }
}

const datagramsOf = (made: ReadonlyArray<Carried | string>): Carried[] => made.filter((each) => typeof each !== 'string')

describe('a UDP socket used from a Worker', () => {
  it('hears what comes, whole and in order, each with bytes of its own', async () => {
    const { remote, arrives } = await bound()
    const sent = [datagram(1), datagram(2, { address: '2001:db8::1', family: 'IPv6', port: 9 }), datagram(0, { data: new Uint8Array(0) }), datagram(4)]
    for (const each of sent) arrives(each)
    const reader = remote.readable.getReader()
    const got: Datagram[] = []
    for (let i = 0; i < sent.length; i++) got.push((await reader.read()).value!)
    expect(got).toEqual(sent)
    expect(got[0]!.data.buffer.byteLength).toBe(2)
  })

  it('sends what it writes in order, with its time to live, and may use the buffer again at once', async () => {
    const { remote, made } = await bound()
    const writer = remote.writable.getWriter()
    const buffer = new Uint8Array([0, 1])
    await writer.write(datagram(1, { data: buffer, ttl: 1 }) as Datagram)
    buffer.fill(99)
    for (const number of [2, 3]) await writer.write(datagram(number))
    await vi.waitFor(() => { expect(made).toHaveLength(3) })
    expect(made).toEqual([datagram(1, { ttl: 1 }), datagram(2), datagram(3)])
  })

  it('loses none of 5,000 either way when both sides keep up', async () => {
    const { remote, arrives, made } = await bound()
    const reader = remote.readable.getReader()
    const heard: number[] = []
    const reading = (async () => { while (heard.length < 5000) heard.push(numberOf((await reader.read()).value!)) })()
    const writer = remote.writable.getWriter()
    const writing = Promise.all(upTo(5000).map(async (n) => { await writer.write(datagram(n)) }))
    for (let next = 0; next < 5000;) {
      if (arrives(datagram(next))) next++
      else await turn(0)
    }
    await Promise.all([reading, writing])
    await vi.waitFor(() => { expect(made).toHaveLength(5000) })
    expect(heard).toEqual(upTo(5000))
    expect(datagramsOf(made).map(numberOf)).toEqual(upTo(5000))
  })

  it('stops taking from the page when nothing is read, so that the browser drops and no queue grows', async () => {
    const { remote, arrives } = await bound()
    let taken = 0
    for (let i = 0; i < 5000; i++) {
      if (arrives(datagram(i))) taken++
      if (i % 50 === 0) await turn(0)
    }
    expect(taken).toBeLessThanOrEqual(2 * IN_WINDOW + 1)
    // What did come is there, and reading makes room again.
    const reader = remote.readable.getReader()
    for (let i = 0; i < taken; i++) await reader.read()
    await vi.waitFor(() => { expect(arrives(datagram(7))).toBe(true) })
    expect(numberOf((await reader.read()).value!)).toBe(7)
  })

  it('keeps to that window when the page\'s writing has ended and its reading has not', async () => {
    const { arrives, failWriting } = await bound()
    let taken = 0
    const flood = async (): Promise<void> => {
      for (let i = 0; i < 1000; i++) {
        if (arrives(datagram(i))) taken++
        if (i % 50 === 0) await turn(0)
      }
    }
    await flood()
    failWriting(new Error('over'))
    await flood()
    expect(taken).toBeLessThanOrEqual(2 * IN_WINDOW + 2)
  })

  it('has its writes wait when the page takes none', async () => {
    const { remote } = await bound(async () => await new Promise<never>(() => {}))
    const writer = remote.writable.getWriter()
    let answered = 0
    for (const number of upTo(500)) void writer.write(datagram(number)).then(() => { answered++ }, () => {})
    await turn()
    expect(answered).toBe(OUT_WINDOW)
  })

  it('carries what no batch can say as it is, in its place', async () => {
    const { remote, made } = await bound()
    const writer = remote.writable.getWriter()
    const all = [datagram(1), datagram(2, { ttl: 1.5 }), datagram(3, { port: 70_000 }), datagram(4)]
    for (const each of all) await writer.write(each as Datagram)
    await vi.waitFor(() => { expect(made).toHaveLength(all.length) })
    expect(made).toEqual(all)
  })

  it('has what it wrote made before its close', async () => {
    const { remote, made } = await bound(async () => { await turn(1) })
    const writer = remote.writable.getWriter()
    for (const number of upTo(10)) await writer.write(datagram(number))
    await remote.close()
    expect(datagramsOf(made).map(numberOf)).toEqual(upTo(10))
    expect(made.at(-1)).toBe('closed')
  })

  it('has what it wrote on its way before it says that it has ended', async () => {
    const { remote } = await bound()
    const order: string[] = []
    const post = vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementation((message: unknown) => { if (typeof message === 'object' && message !== null && 'datagrams' in message) order.push('datagrams') })
    try {
      const parent = parentOf((message) => { order.push((message as { type: string }).type) }, () => {})
      const writer = remote.writable.getWriter()
      await writer.write(datagram(1))
      parent.post({ type: 'exit', code: 0, signal: null })
      expect(order).toEqual(['datagrams', 'exit'])
    } finally {
      post.mockRestore()
    }
  })

  it('answers close() and abort() once the page has made them', async () => {
    const closing = await bound()
    const writer = closing.remote.writable.getWriter()
    void writer.write(datagram(1))
    await writer.close()
    expect(closing.made).toEqual([datagram(1), 'ended'])
    await server?.dispose()
    const aborting = await bound()
    await aborting.remote.writable.abort()
    expect(aborting.made).toEqual(['aborted'])
  })

  it('ends its reading as the page\'s ends, after the datagrams before it', async () => {
    const { remote, arrives, endReading } = await bound()
    arrives(datagram(1))
    endReading()
    const reader = remote.readable.getReader()
    expect(numberOf((await reader.read()).value!)).toBe(1)
    expect((await reader.read()).done).toBe(true)
  })

  it('fails both ways with the code the page\'s failed with', async () => {
    const { remote, endReading, failWriting } = await bound()
    const lost = Object.assign(new Error('revoked'), { code: 'revoked' })
    endReading(lost)
    failWriting(lost)
    await expect(remote.readable.getReader().read()).rejects.toMatchObject({ code: 'revoked' })
    await expect(remote.writable.getWriter().closed).rejects.toMatchObject({ code: 'revoked' })
  })

  it('cancels the page\'s reading with its own', async () => {
    const { remote, made } = await bound()
    await remote.readable.cancel()
    await vi.waitFor(() => { expect(made).toEqual(['cancelled']) })
  })

  it('serves a Worker of its own the same way', async () => {
    const { remote, arrives, made } = await bound()
    const nested = new MessageChannel()
    const middle = serveOrivon(nested.port1, { net: { udpBind: async () => remote } })
    try {
      const inner = await (createOrivonClient(nested.port2) as unknown as { net: { udpBind: () => Promise<UdpSocket> } }).net.udpBind()
      arrives(datagram(5))
      expect(numberOf((await inner.readable.getReader().read()).value!)).toBe(5)
      await inner.writable.getWriter().write(datagram(6))
      await vi.waitFor(() => { expect(made).toHaveLength(1) })
      expect(datagramsOf(made).map(numberOf)).toEqual([6])
    } finally {
      await middle.dispose()
      nested.port2.close()
    }
  })
})

describe('a batch', () => {
  const unpacked = (batch: Batch): Carried[] => {
    const out: Carried[] = []
    eachDatagram(batch, (each) => { out.push({ ...each, data: each.data.slice() }) })
    return out
  }

  it('holds what does not fit the room it starts with', () => {
    const packer = new Packer()
    const all = [datagram(0, { data: new Uint8Array(65_507).fill(1) }), datagram(0, { data: new Uint8Array(65_507).fill(2) }), datagram(3)]
    for (const each of all) expect(packer.add(each)).toBe(true)
    expect(unpacked(packer.take())).toEqual(all)
    expect(packer.count).toBe(0)
  })

  it('ends at the last address it can name', () => {
    const packer = new Packer()
    for (let i = 0; i < 256; i++) expect(packer.add(datagram(i, { address: `10.0.0.${i}` }))).toBe(true)
    expect(packer.add(datagram(256, { address: '10.0.1.0' }))).toBe(false)
    expect(packer.add(datagram(256, { address: '10.0.0.255' }))).toBe(true)
    expect(unpacked(packer.take()).map(({ address }) => address).slice(-2)).toEqual(['10.0.0.255', '10.0.0.255'])
  })

  it.each<[string, Partial<Carried>]>([
    ['a port that is none', { port: 65_536 }], ['a TTL of 0', { ttl: 0 }], ['a TTL past a byte', { ttl: 256 }], ['bytes that are none', { data: 'x' as unknown as Uint8Array }]
  ])('does not take %s', (_name, over) => {
    expect(fits(datagram(1, over))).toBe(false)
  })
})
