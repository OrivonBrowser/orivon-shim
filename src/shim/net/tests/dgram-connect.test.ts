// `connect`, `disconnect` and `remoteAddress` of the shim's dgram socket beside node:dgram: the same program on each,
// over a fake broker whose sockets deliver to one another in memory, and Node's over the loopback of this machine.

import * as nodeDgram from 'node:dgram'
import { isIP } from 'node:net'
import { describe, expect, it } from 'vitest'
import { Socket } from '../dgram-socket.js'
import type { UdpBindFn } from '../dgram-socket.js'

interface Datagram { data: Uint8Array, address: string, port: number, family: 'IPv4' | 'IPv6' }

/** Sockets that hand each datagram to the one bound on its port, all on 127.0.0.1. */
function fakeNetwork (): UdpBindFn {
  const bound = new Map<number, (datagram: Datagram) => void>()
  let next = 50000
  return async ({ port }) => {
    const own = port === 0 ? next++ : port
    let push!: (datagram: Datagram) => void
    const readable = new ReadableStream<Datagram>({ start (controller) { push = (datagram) => { controller.enqueue(datagram) } } })
    bound.set(own, push)
    const writable = new WritableStream<Datagram>({
      write (datagram) { bound.get(datagram.port)?.({ ...datagram, address: '127.0.0.1', port: own, data: datagram.data.slice() }) }
    })
    return { localAddress: '0.0.0.0', localPort: own, readable, writable, refusals: new ReadableStream(), close: async () => { bound.delete(own) } } as never
  }
}

type Make = (options?: { lookup?: (host: string) => Promise<string> }) => nodeDgram.Socket

const nodeMake: Make = (options) => nodeDgram.createSocket(options?.lookup === undefined
  ? { type: 'udp4' }
  : { type: 'udp4', lookup: ((host: string, _options: unknown, done: (error: Error | null, address?: string, family?: number) => void) => {
      // Node asks its lookup for the address it binds too.
      if (isIP(host) !== 0) done(null, host, 4)
      else options.lookup!(host).then((found) => { done(null, found, 4) }, (error: Error) => { done(error) })
    }) as never })

function shimMake (): Make {
  const bind = fakeNetwork()
  return (options) => new Socket(bind, options?.lookup) as unknown as nodeDgram.Socket
}

const thrown = (call: () => unknown): unknown => { try { call(); return 'ok' } catch (error) { return [(error as Error).name, (error as { code?: string }).code, (error as Error).message] } }
const once = async <T>(emitter: nodeDgram.Socket, event: string): Promise<T> => await new Promise((resolve) => { emitter.once(event, resolve) })
const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

async function both (program: (make: Make) => Promise<unknown>): Promise<[unknown, unknown]> {
  return [await program(shimMake()), await program(nodeMake)]
}

describe('dgram connect', () => {
  it('sends to the peer, hears only the peer, and reports it', async () => {
    const [shim, node] = await both(async (make) => {
      const server = make(); const other = make(); const client = make()
      const seen: unknown[] = []
      server.bind(0); other.bind(0)
      await Promise.all([once(server, 'listening'), once(other, 'listening')])
      const port = server.address().port
      server.on('message', (message, from) => { seen.push(`server:${String(message)}`); server.send('pong', from.port, from.address) })
      client.on('message', (message) => { seen.push(`client:${String(message)}`) })
      const connected = once(client, 'connect')
      seen.push(client.connect(port) as unknown)
      seen.push('early', thrown(() => client.connect(port)), thrown(() => client.remoteAddress()), thrown(() => client.disconnect()))
      await connected
      const peer = client.remoteAddress()
      seen.push({ ...peer, port: peer.port === port }, client.address().address)
      seen.push(thrown(() => client.connect(port)))
      client.send('a'); client.send(Buffer.from('xbx'), 1, 1)
      await sleep(60)
      other.send('stray', client.address().port, '127.0.0.1')
      await sleep(60)
      seen.push(thrown(() => client.send('c', port, '127.0.0.1')), thrown(() => client.send(Buffer.from('d'), 0, 1, port)))
      await sleep(60)
      client.disconnect()
      seen.push(thrown(() => client.remoteAddress()), thrown(() => client.disconnect()), thrown(() => client.send('e')))
      // Disconnected, it sends where it is told again.
      client.send('f', port, '127.0.0.1')
      await sleep(60)
      client.close(); server.close(); other.close()
      return seen
    })
    expect(shim).toEqual(node)
  })

  it('refuses what Node refuses at the call, and a closed socket', async () => {
    const [shim, node] = await both(async (make) => {
      const socket = make()
      const out: unknown[] = [thrown(() => socket.remoteAddress()), thrown(() => socket.disconnect())]
      for (const port of [0, 70000, undefined]) out.push(thrown(() => socket.connect(port as number)))
      out.push(thrown(() => socket.connect(80, 5 as never)))
      const closed = make()
      closed.close()
      await sleep(10)
      out.push(thrown(() => closed.connect(80)), thrown(() => closed.disconnect()), thrown(() => closed.remoteAddress()))
      return out
    })
    expect(shim).toEqual(node)
  })

  it('tells the callback a name that does not resolve, else emits it, and stays disconnected', async () => {
    const lookup = async (): Promise<string> => { throw Object.assign(new Error('getaddrinfo ENOTFOUND nowhere.test'), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'nowhere.test' }) }
    const [shim, node] = await both(async (make) => {
      const withCallback = make({ lookup })
      const told = await new Promise((resolve) => { withCallback.connect(80, 'nowhere.test', ((error: Error & { code?: string }) => { resolve([error.code, thrown(() => withCallback.remoteAddress())]) }) as never) })
      const silent = make({ lookup })
      const emitted = once<Error & { code?: string }>(silent, 'error')
      silent.connect(80, 'nowhere.test')
      const code = (await emitted).code
      withCallback.close(); silent.close()
      return [told, code]
    })
    expect(shim).toEqual(node)
  })

  it.each([
    ['2001:DB8::1', '2001:db8::1'],
    ['2001:db8:0:0:0:0:0:1', '2001:db8::1'],
    ['::FFFF:192.0.2.1', '::ffff:192.0.2.1']
  ])('hears a peer written as %s, and reports it in the short form', async (written, canonical) => {
    let deliver!: (datagram: Datagram) => void
    const bind: UdpBindFn = async () => ({
      localAddress: '::', localPort: 50000,
      readable: new ReadableStream<Datagram>({ start: (controller) => { deliver = (datagram) => { controller.enqueue(datagram) } } }),
      writable: new WritableStream<Datagram>(), refusals: new ReadableStream(), close: async () => {}
    }) as never
    const client = new Socket(bind) as unknown as nodeDgram.Socket
    await new Promise<void>((resolve) => { client.connect(5000, written, () => { resolve() }) })
    expect(client.remoteAddress().address).toBe(canonical)
    const heard = once<Buffer>(client, 'message')
    deliver({ data: new TextEncoder().encode('pong'), address: canonical, port: 5000, family: 'IPv6' })
    expect(String(await heard)).toBe('pong')
    client.close()
  })
})
