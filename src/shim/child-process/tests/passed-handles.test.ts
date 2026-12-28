// The two orders a fork cannot be made to produce on demand: a connection reset before its receiver opens it, and one
// handed over as its receiver closes the shared server. The two ends of an IPC channel are joined here, over real
// loopback connections, so each order is set by hand. Node's answers: the receiver hears ECONNRESET, and a connection a
// closing process never accepted is taken by another that listens.

import * as clientNet from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import shimNet from '../../net/net.js'
import type { Server } from '../../net/server.js'
import type { Socket } from '../../net/socket.js'
import { kShare } from '../../net/passable.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { LINGER_IDLE_MS } from '../../cluster/linger.js'
import { carrySocket } from '../passed-socket.js'
import { HandleChannel, sendArguments } from '../send-handle.js'

beforeEach(() => {
  const listen = listenViaRealSocket()
  vi.stubGlobal('orivon', { net: { listen: async (options: { port: number, scope: 'local' | 'network' }) => await listen(options) } })
})
afterEach(() => { vi.unstubAllGlobals() })

const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }
const listening = async (server: Server): Promise<number> => await new Promise((resolve) => { server.listen(0, '127.0.0.1', () => { resolve((server.address() as { port: number }).port) }) })
const answer = async (port: number): Promise<string> => await new Promise((resolve) => {
  const socket = clientNet.connect(port, '127.0.0.1')
  let text = ''
  socket.on('data', (data) => { text += String(data) })
  socket.on('error', (error: NodeJS.ErrnoException) => { resolve(error.code ?? error.message) })
  socket.on('close', () => { resolve(text) })
})

/** Two ends of an IPC channel; `take` is what the second does with a handle. */
/** A channel whose own messages and the app's go the same way, as nothing here tells them apart. */
const twice = (post: (message: unknown) => void): HandleChannel => new HandleChannel(post, post)

function joined (take: (handle: unknown) => void): HandleChannel {
  let sender: HandleChannel | undefined
  const receiver = twice((message) => { const copy = structuredClone(message); setTimeout(() => { sender!.receive(copy, () => {}) }, 1) })
  sender = twice((message) => { const copy = structuredClone(message); setTimeout(() => { receiver.receive(copy, (_, handle) => { take(handle) }) }, 1) })
  return sender
}

it('tells a receiver of a reset that came before it opened the connection', async () => {
  const late: unknown[] = []
  const events: string[] = []
  let received: Socket | undefined
  const server = shimNet.createServer({ pauseOnConnect: true }, (socket: Socket) => {
    twice((message) => { late.push(structuredClone(message)) }).send('m', sendArguments('m', socket, undefined, undefined))
  })
  const port = await listening(server)
  const client = clientNet.connect(port, '127.0.0.1', () => { setTimeout(() => { client.resetAndDestroy() }, 50) })
  client.on('error', () => {})
  await wait(300)
  const child = twice(() => {})
  for (const message of late) {
    child.receive(message, (_, handle) => {
      received = handle as Socket
      received.on('error', (error: NodeJS.ErrnoException) => { events.push(`error ${String(error.code)}`) })
      received.on('close', () => { events.push('close') })
      received.resume()
    })
  }
  await wait(500)
  expect(events).toEqual(['error ECONNRESET', 'close'])
  server.close()
})

describe('a connection handed over as its receiver closes the shared server', () => {
  /** The receiver closes in the turn the connection is handed to it, so it never takes it. */
  async function crossing (parentListens: boolean, others: number): Promise<string> {
    const servers: Server[] = []
    const server = parentListens ? shimNet.createServer((socket: Socket) => { socket.end('parent') }) : shimNet.createServer()
    const port = await listening(server)
    for (let at = 0; at <= others; at++) {
      joined((handle) => {
        const shared = handle as Server
        servers.push(shared)
        shared.on('connection', (socket: Socket) => { socket.end(`child ${String(at)}`) })
      }).send('m', sendArguments('m', server, undefined, undefined))
      await wait(30)
    }
    const share = (server as unknown as Record<symbol, { offer: (...args: unknown[]) => boolean }>)[kShare]!
    const offer = share.offer.bind(share)
    let closed = false
    share.offer = (...args) => {
      const taken = offer(...args)
      if (taken && !closed) { closed = true; servers[0]!.close() }
      return taken
    }
    // With the parent listening, the first turn goes to the child.
    const result = await Promise.race([answer(port), wait(3000).then(() => 'left waiting')])
    for (const shared of servers) shared.close()
    server.close()
    return result
  }

  it('goes to the parent when it listens', async () => { expect(await crossing(true, 0)).toBe('parent') })
  it('goes to another receiver when one listens', async () => { expect(await crossing(false, 1)).toBe('child 1') })
  it('is closed when nobody listens', async () => { expect(await crossing(false, 0)).toBe('') })
})

it('waits for nothing on a connection that had closed when its receiver goes', async () => {
  let carried: Socket | undefined
  const server = shimNet.createServer((socket: Socket) => { carried = socket.resume() })
  const port = await listening(server)
  const client = clientNet.connect(port, '127.0.0.1', () => { setTimeout(() => { client.resetAndDestroy() }, 50) })
  client.on('error', () => {})
  await wait(30)
  let closed = false
  const { held } = carrySocket(carried!, false, () => {})
  carried!.once("close", () => { closed = true })
  await wait(300)
  expect(closed).toBe(true)
  const timers = vi.spyOn(globalThis, 'setTimeout')
  held.peerGone()
  expect(timers.mock.calls.filter(([, ms]) => ms === LINGER_IDLE_MS)).toEqual([])
  timers.mockRestore()
  server.close()
})
