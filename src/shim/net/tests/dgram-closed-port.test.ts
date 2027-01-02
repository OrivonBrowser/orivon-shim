// A connected dgram socket hears that nobody listens where it sends, as node:dgram's does on Linux, in a browser whose
// UDP socket can be connected. In a browser without that it hears nothing of it.

import * as nodeDgram from 'node:dgram'
import { describe, expect, it } from 'vitest'
import type { SendRefusal } from '../../../contracts/handles.js'
import { Socket } from '../dgram-socket.js'
import type { UdpBindFn } from '../dgram-socket.js'

interface Datagram { data: Uint8Array, address: string, port: number, family: 'IPv4' | 'IPv6' }

/** A refusal as a browser with `connect` words it: its `platformCode` is not in this package's copy of the types. */
type Report = SendRefusal & { readonly platformCode?: string }

const sleep = async (ms = 20): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** Sockets on 127.0.0.1 where a datagram to a port nobody holds is told to a socket connected to it. */
function fakeNetwork ({ connects = true, allows = true, busy = 0, hangs = false, slow = 1 } = {}): { bind: UdpBindFn, said: string[], tell: (report: Report) => void } {
  const bound = new Map<number, (datagram: Datagram) => void>()
  const said: string[] = []
  let last!: ReadableStreamDefaultController<Report>
  let next = 50000
  const bind: UdpBindFn = async ({ port }) => {
    const own = port === 0 ? next++ : port
    let push!: (datagram: Datagram) => void
    let peer: string | undefined
    let refuse!: ReadableStreamDefaultController<Report>
    const readable = new ReadableStream<Datagram>({ start (controller) { push = (datagram) => { controller.enqueue(datagram) } } })
    const refusals = new ReadableStream<Report>({ start (controller) { refuse = last = controller } })
    bound.set(own, push)
    const writable = new WritableStream<Datagram>({
      write (datagram) {
        said.push(`send ${datagram.port}`)
        const there = bound.get(datagram.port)
        if (there !== undefined) there({ ...datagram, address: '127.0.0.1', port: own, data: datagram.data.slice() })
        // The word comes back from there, after the datagram has left.
        else if (peer === `${datagram.address} ${datagram.port}`) setTimeout(() => { refuse.enqueue({ address: datagram.address, port: datagram.port, code: 'unreachable', platformCode: 'ECONNREFUSED' }) }, 5)
      }
    })
    const members = {
      connect: async (wanted: { address: string, port: number }) => {
        await sleep(slow)
        if (hangs) await new Promise(() => {})
        said.push(`connect ${wanted.address} ${wanted.port}`)
        if (!allows) throw Object.assign(new Error('no'), { code: 'denied' })
        peer = `${wanted.address} ${wanted.port}`
      },
      disconnect: async () => {
        await sleep(slow)
        if (busy > 0) { busy--; said.push('disconnect refused'); throw Object.assign(new Error('too many calls'), { code: 'limit' }) }
        said.push('disconnect')
        peer = undefined
      }
    }
    return { localAddress: '0.0.0.0', localPort: own, readable, writable, refusals, close: async () => { bound.delete(own) }, ...(connects ? members : {}) } as never
  }
  return { bind, said, tell: (report) => { last.enqueue(report) } }
}

const shimMake = (bind: UdpBindFn): nodeDgram.Socket => new Socket(bind) as unknown as nodeDgram.Socket
const connected = async (socket: nodeDgram.Socket, port: number): Promise<void> => { await new Promise<void>((resolve) => { socket.connect(port, resolve) }) }
const told = (error: NodeJS.ErrnoException): unknown[] => [error.message, error.code, error.errno, error.syscall, 'address' in error, 'port' in error]

/** A port of this machine, or of the fake network, that nothing holds. */
async function closedPort (make: () => nodeDgram.Socket): Promise<number> {
  const socket = make()
  await new Promise<void>((resolve) => { socket.bind(0, resolve) })
  const { port } = socket.address()
  await new Promise<void>((resolve) => { socket.close(resolve) })
  return port
}

/** Two sends to a closed port: what each callback and each 'error' says, and whether the socket stays connected. */
async function program (make: () => nodeDgram.Socket): Promise<unknown[]> {
  const port = await closedPort(make)
  const client = make()
  const seen: unknown[] = []
  client.on('error', (error) => { seen.push(['error', ...told(error)]) })
  await connected(client, port)
  for (let sent = 0; sent < 2; sent++) {
    client.send('a', (error) => { seen.push(['sent', error]) })
    await sleep(40)
  }
  seen.push(client.remoteAddress().port === port)
  client.close()
  return seen
}

describe('a connected dgram socket sending to a closed port', () => {
  it.runIf(process.platform === 'linux')('tells the program what node:dgram tells it', async () => {
    const { bind } = fakeNetwork()
    expect(await program(() => shimMake(bind))).toEqual(await program(() => nodeDgram.createSocket('udp4')))
  })

  it('is told by an error event each time, after the send', async () => {
    const { bind, said } = fakeNetwork()
    const seen = await program(() => shimMake(bind))
    expect(seen.map((each) => Array.isArray(each) ? [each[0], each[2]] : each)).toEqual([['sent', undefined], ['error', 'ECONNREFUSED'], ['sent', undefined], ['error', 'ECONNREFUSED'], true])
    expect(said.filter((each) => each.startsWith('connect'))).toHaveLength(1)
  })

  it.each([['has no connect', { connects: false }], ['refuses it', { allows: false }]])('hears nothing where the browser %s', async (_name, browser) => {
    const { bind } = fakeNetwork(browser)
    expect(await program(() => shimMake(bind))).toEqual([['sent', null], ['sent', null], true])
  })

  it('says nothing of a refusal of another kind or of another peer', async () => {
    const { bind, tell } = fakeNetwork()
    const client = shimMake(bind)
    const errors: unknown[] = []
    client.on('error', (error) => { errors.push(error) })
    await connected(client, 9)
    tell({ address: '127.0.0.1', port: 9, code: 'denied' })
    tell({ address: '127.0.0.1', port: 10, code: 'unreachable', platformCode: 'ECONNREFUSED' })
    await sleep()
    expect(errors).toEqual([])
    client.close()
  })

  it('lets the browser\'s socket go at disconnect and asks again at the next connect', async () => {
    const { bind, said, tell } = fakeNetwork()
    const client = shimMake(bind)
    const errors: unknown[] = []
    client.on('error', (error) => { errors.push(error) })
    await connected(client, 9)
    client.disconnect()
    tell({ address: '127.0.0.1', port: 9, code: 'unreachable', platformCode: 'ECONNREFUSED' })
    await connected(client, 10)
    await sleep()
    expect([said.filter((each) => !each.startsWith('send')), errors]).toEqual([['connect 127.0.0.1 9', 'disconnect', 'connect 127.0.0.1 10'], []])
    client.close()
  })

  const bound = async (socket: nodeDgram.Socket): Promise<void> => { await new Promise<void>((resolve) => { socket.bind(0, resolve) }) }

  it('is connected a tick after connect, as before, and sends once the browser\'s socket is', async () => {
    const { bind, said } = fakeNetwork({ slow: 30 })
    const client = shimMake(bind)
    // Port 9 is held by nobody, which this test is not about.
    client.on('error', () => {})
    await bound(client)
    let heard = false
    client.connect(9, () => { heard = true })
    await sleep(0)
    expect([heard, client.remoteAddress().port]).toEqual([true, 9])
    client.send('a')
    await sleep(60)
    expect(said).toEqual(['connect 127.0.0.1 9', 'send 9'])
    client.close()
  })

  it('lets nothing sent after disconnect overtake it', async () => {
    const { bind, said } = fakeNetwork({ slow: 30 })
    const client = shimMake(bind)
    await bound(client)
    await connected(client, 9)
    client.disconnect()
    client.send('a', 10, '127.0.0.1')
    await sleep(100)
    expect(said).toEqual(['connect 127.0.0.1 9', 'disconnect', 'send 10'])
    client.close()
  })

  it('sends after a second where the browser never answers the connect', async () => {
    const { bind, said } = fakeNetwork({ hangs: true })
    const client = shimMake(bind)
    await connected(client, 9)
    client.send('a')
    await sleep(1300)
    expect(said).toEqual(['send 9'])
    client.close()
  })

  it('writes what was sent before close', async () => {
    const { bind, said } = fakeNetwork({ slow: 30 })
    const client = shimMake(bind)
    await bound(client)
    await connected(client, 9)
    let failed: unknown = 'no callback'
    client.send('a', (error) => { failed = error })
    await new Promise<void>((resolve) => { client.close(resolve) })
    await sleep()
    expect([said, failed]).toEqual([['connect 127.0.0.1 9', 'send 9'], null])
  })

  it('asks a disconnect the call budget refused again, before what is sent next', async () => {
    const { bind, said } = fakeNetwork({ busy: 2 })
    const client = shimMake(bind)
    await connected(client, 9)
    client.disconnect()
    client.send('a', 10, '127.0.0.1')
    await sleep(150)
    expect(said).toEqual(['connect 127.0.0.1 9', 'disconnect refused', 'disconnect refused', 'disconnect', 'send 10'])
    client.close()
  })

  it('gives that disconnect up when the socket closes', async () => {
    const { bind, said } = fakeNetwork({ busy: 1000 })
    const client = shimMake(bind)
    await connected(client, 9)
    client.disconnect()
    await sleep(40)
    await new Promise<void>((resolve) => { client.close(resolve) })
    await sleep(900)
    const asked = said.length
    await sleep(900)
    expect(said).toHaveLength(asked)
  })
})
