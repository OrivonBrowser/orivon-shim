// The same scenarios run on Node's `dgram` and on the shim's, over real loopback ports: what an app can see of each
// (events in order, callback arguments, error codes and messages) is the same.

import * as nodeDgram from 'node:dgram'
import { BlockList as NodeBlockList } from 'node:net'
import { describe, expect, it } from 'vitest'
import { bindViaRealUdp } from '../../tests/support/real-udp-bridge.js'
import { BlockList } from '../block-list.js'
import { Socket, type SocketOptions } from '../dgram-socket.js'
import { createSocket } from '../dgram.js'

type Create = (options?: Record<string, unknown>) => any
interface Side { create: Create, BlockList: new () => any }

const node: Side = {
  create: (options = {}) => nodeDgram.createSocket({ type: 'udp4', ...options }),
  BlockList: NodeBlockList
}
const shim: Side = {
  create: (options = {}) => new Socket(bindViaRealUdp(), undefined, { type: 'udp4', ...options } as SocketOptions),
  BlockList
}

const HOST = '127.0.0.1'

/** What `call` throws, or what it answers. */
function outcome (call: () => unknown): unknown {
  try { return call() ?? 'ok' } catch (error) {
    const { name, code, message } = error as Error & { code?: string }
    return { name, code, message }
  }
}

const once = async (socket: any, event: string): Promise<any[]> => await new Promise((resolve) => socket.once(event, (...args: unknown[]) => { resolve(args) }))
const bound = async (side: Side, options?: Record<string, unknown>): Promise<any> => {
  const socket = side.create(options)
  socket.bind(0, HOST)
  await once(socket, 'listening')
  return socket
}
const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 100)) }
const sent = async (socket: any, ...args: unknown[]): Promise<unknown[]> => await new Promise((resolve) => {
  socket.send(...args, (error: (Error & { code?: string }) | null, bytes?: number) => { resolve([error === null ? null : error.code, bytes]) })
})

async function both (scenario: (side: Side) => Promise<unknown>): Promise<void> {
  const expected = await scenario(node)
  expect(await scenario(shim)).toEqual(expected)
}

describe('dgram.Socket beside Node', () => {
  it('refuses calls in the wrong state or with wrong arguments, as Node does', async () => {
    await both(async (side) => {
      const fresh = side.create()
      const seen: unknown[] = [
        outcome(() => fresh.address()),
        outcome(() => fresh.remoteAddress()),
        outcome(() => fresh.disconnect()),
        outcome(() => fresh.connect(0)),
        outcome(() => fresh.connect(1, 5)),
        outcome(() => fresh.send('a', 0, HOST)),
        outcome(() => fresh.send(5, 1, HOST)),
        outcome(() => fresh.send(['a', 5], 1, HOST)),
        outcome(() => fresh.send(['a'], 0, 1, 1, HOST)),
        outcome(() => fresh.send('a', 2, 1, 1, HOST)),
        outcome(() => fresh.send('a', 0, 2, 1, HOST)),
        outcome(() => fresh.send('a', 1, 5)),
        outcome(() => fresh.sendto('a', 0, 1, 1, 5)),
        outcome(() => fresh.getSendQueueSize()),
        outcome(() => fresh.getSendQueueCount())
      ]
      fresh.close()
      const socket = await bound(side)
      seen.push(outcome(() => { socket.bind(0) }))
      socket.connect(9, HOST)
      seen.push(outcome(() => { socket.connect(9, HOST) }))
      await once(socket, 'connect')
      seen.push(outcome(() => { socket.send('a', 9, HOST) }), outcome(() => { socket.send('a', 0, 1, 9) }))
      socket.close()
      seen.push(outcome(() => { socket.close() }), outcome(() => socket.address()), outcome(() => { socket.send('a', 9, HOST) }))
      return seen
    })
  })

  it('connects, sends every connected form, hears its peer only and disconnects', async () => {
    await both(async (side) => {
      const peer = await bound(side)
      const other = await bound(side)
      const client = await bound(side)
      const heard: string[] = []
      const got: string[] = []
      peer.on('message', (message: Uint8Array) => { heard.push(String.fromCharCode(...message)) })
      client.on('message', (message: Uint8Array) => { got.push(String.fromCharCode(...message)) })
      const port = peer.address().port as number
      await new Promise<void>((resolve) => { client.connect(port, HOST, () => { resolve() }) })
      const remote = client.remoteAddress()
      const seen: unknown[] = [remote.address, remote.family, remote.port === port, client.address().address]
      seen.push(await sent(client, 'one'))
      seen.push(await sent(client, 'xtwox', 1, 3))
      seen.push(await sent(client, ['th', Uint8Array.from([114, 101, 101])]))
      seen.push(await sent(client, []))
      await sent(other, 'stranger', client.address().port, HOST)
      await sent(peer, 'peer', client.address().port, HOST)
      await settle()
      client.disconnect()
      seen.push(outcome(() => client.remoteAddress()))
      seen.push(heard, got)
      for (const socket of [peer, other, client]) socket.close()
      return seen
    })
  })

  it('keeps what is asked before the bind, in order, and a close behind it', async () => {
    await both(async (side) => {
      const peer = await bound(side)
      const heard: string[] = []
      peer.on('message', (message: Uint8Array) => { heard.push(String.fromCharCode(...message)) })
      const port = peer.address().port as number
      const client = side.create()
      const events: unknown[] = []
      client.on('listening', () => { events.push('listening') })
      client.on('connect', () => { events.push('connect') })
      client.on('close', () => { events.push('close') })
      client.connect(port, HOST, () => {
        client.send('first', (error: unknown, bytes: number) => { events.push(['sent', error, bytes]) })
        client.send('second')
        events.push(client.getSendQueueCount() >= 0)
      })
      const closed = once(client, 'close')
      await settle()
      client.close('not a function')
      await closed
      await settle()
      peer.close()
      return [events, heard]
    })
  })

  it('tells a failed send to its callback only, and an address it cannot bind as an "error"', async () => {
    await both(async (side) => {
      const client = await bound(side)
      const errors: unknown[] = []
      client.on('error', (error: Error) => { errors.push(error.message) })
      const big = new Uint8Array(70000)
      client.send(big, 9, HOST)
      const seen: unknown[] = [await sent(client, big, 9, HOST)]
      client.close()
      const wrong = side.create()
      wrong.bind(0, '1.1.1.1')
      const [error] = await once(wrong, 'error')
      seen.push({ code: error.code, syscall: error.syscall, message: error.message, port: error.port }, errors)
      wrong.close()
      return seen
    })
  })

  it('reads the signal, lookup and block list options', async () => {
    await both(async (side) => {
      const seen: unknown[] = []
      const controller = new AbortController()
      const aborted = side.create({ signal: controller.signal })
      const closed = once(aborted, 'close')
      controller.abort()
      await closed
      seen.push(outcome(() => { aborted.close() }))
      seen.push(outcome(() => side.create({ signal: 5 })))

      const asked: unknown[] = []
      const peer = await bound(side)
      const port = peer.address().port as number
      const looking = side.create({
        lookup: (name: string, family: number, callback: (error: null, ip: string, family: number) => void) => {
          asked.push([name, family])
          callback(null, HOST, 4)
        }
      })
      // Node's lookup may answer at once, so 'listening' can come from inside bind().
      const listening = once(looking, 'listening')
      looking.bind(0)
      await listening
      seen.push(await sent(looking, 'a', port, 'somewhere.test'), await sent(looking, 'a', port), asked)
      looking.close()

      const list = new side.BlockList()
      list.addAddress(HOST)
      const sending = await bound(side, { sendBlockList: list })
      seen.push(await sent(sending, 'a', port, HOST))
      const refused = await new Promise<any>((resolve) => { sending.connect(port, HOST, resolve) })
      seen.push([refused.code, refused.message])
      sending.close()
      const receiving = await bound(side, { receiveBlockList: list })
      let heard = 0
      receiving.on('message', () => { heard += 1 })
      await sent(peer, 'a', receiving.address().port, HOST)
      await settle()
      seen.push(heard)
      receiving.close()
      peer.close()
      return seen
    })
  })

  // The errors are the host's.
  it.skipIf(process.platform === 'win32')('reads buffer sizes once bound, and refuses them before', async () => {
    await both(async (side) => {
      const fresh = side.create()
      const before = outcome(() => fresh.getRecvBufferSize())
      fresh.close()
      const socket = await bound(side)
      const sizes = [typeof socket.getRecvBufferSize(), typeof socket.getSendBufferSize()]
      socket.close()
      return [before, sizes]
    })
  })

  it('createSocket refuses a type that is not udp4 or udp6', () => {
    for (const type of [undefined, 'udp5', {}]) {
      expect(outcome(() => createSocket(type))).toEqual(outcome(() => nodeDgram.createSocket(type as never)))
    }
  })
})
