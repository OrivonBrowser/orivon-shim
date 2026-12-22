// More of what Node's own tests of `net` found: each case run on Node's module and on the shim's, over the loopback.

import * as nodeHttp from 'node:http'
import * as nodeNet from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import shimNet from '../net.js'
import shimHttp from '../../http/http.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'

type Net = typeof nodeNet
const sides: Record<'node' | 'shim', Net> = { node: nodeNet, shim: shimNet as unknown as Net }

beforeEach(() => { vi.stubGlobal('orivon', { net: { listen: listenViaRealSocket(), connect: connectViaRealSocket() } }) })
afterEach(() => { vi.unstubAllGlobals() })

const bound = async (server: nodeNet.Server): Promise<number> => {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return (server.address() as { port: number }).port
}
const closed = async (socket: nodeNet.Socket): Promise<void> => { await new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) }) }
const code = (error: unknown): unknown => (error as { code?: string } | null | undefined)?.code ?? null
const thrown = (run: () => unknown): unknown => { try { run(); return 'ran' } catch (error) { return [code(error), (error as Error).message] } }

/** A function with no `new`, and an object that inherits from it, as old code writes them. */
async function calledWithoutNew (net: Net): Promise<unknown[]> {
  const Server = net.Server as unknown as (listener?: (socket: nodeNet.Socket) => void) => nodeNet.Server
  const Socket = net.Socket as unknown as () => nodeNet.Socket
  const server = Server((socket) => { socket.end((socket as unknown as { server: unknown }).server === server ? 'mine' : 'other') })
  const made = new net.Server()
  const plain = Socket()
  const Inherits = function (this: nodeNet.Server): void { (net.Server as unknown as Function).call(this) } as unknown as new () => nodeNet.Server
  Object.setPrototypeOf(Inherits.prototype, net.Server.prototype)
  const inherited = new Inherits()
  const port = await bound(server)
  plain.connect(port, '127.0.0.1')
  let got = ''
  plain.on('data', (data) => { got += String(data) })
  await closed(plain)
  const inheritedPort = await bound(inherited)
  server.close()
  inherited.close()
  return [server instanceof net.Server, made instanceof net.Server, plain instanceof net.Socket, plain.constructor === net.Socket, got, inheritedPort > 0]
}

/** A socket connected again from its own 'close', twice. */
async function reconnects (net: Net): Promise<unknown[]> {
  const server = net.createServer((socket) => { socket.end('hi') })
  const port = await bound(server)
  const socket = new net.Socket()
  const log: unknown[] = []
  socket.on('data', (data) => { log.push(String(data)) })
  socket.on('end', () => { log.push('end') })
  for (let round = 0; round < 3; round += 1) {
    socket.connect(port, '127.0.0.1')
    await closed(socket)
    log.push('close', socket.destroyed, socket.pending, socket.bytesRead)
  }
  server.close()
  return log
}

/** A write after both sides ended on the peer's end. */
async function writesAfterTheEnd (net: Net): Promise<unknown[]> {
  const server = net.createServer((socket) => { socket.end() })
  const socket = net.connect(await bound(server), '127.0.0.1')
  const log: unknown[] = []
  socket.on('error', (error) => { log.push('error', code(error), error.message) })
  socket.on('end', () => {
    socket.end()
    socket.write('late', (error) => { log.push('callback', code(error)) })
  })
  socket.resume()
  await closed(socket)
  server.close()
  return log
}

/** A write made while connecting to a port nobody listens on. */
async function writesBeforeARefusal (net: Net): Promise<unknown[]> {
  const server = net.createServer()
  const port = await bound(server)
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  const socket = net.connect(port, '127.0.0.1')
  const log: unknown[] = []
  socket.on('error', (error) => { log.push('error', code(error)) })
  socket.write('early', (error) => { log.push('callback', code(error)) })
  await closed(socket)
  await new Promise((resolve) => setTimeout(resolve, 20))
  return log.sort()
}

/** `onread`: the program's buffer and callback, a `false` that stops the reading, and no 'data'. */
async function readsIntoABuffer (net: Net): Promise<unknown[]> {
  const server = net.createServer((socket) => { socket.end('abcdefghij') })
  const port = await bound(server)
  const log: unknown[] = []
  let text = ''
  let calls = 0
  const buffer = Buffer.alloc(4)
  const socket = net.connect({
    port,
    host: '127.0.0.1',
    onread: {
      buffer,
      callback: function (this: unknown, length: number, into: Uint8Array) {
        if (this !== socket) log.push('another this')
        text += Buffer.from(into.subarray(0, length)).toString()
        calls += 1
        if (calls > 1) return true
        setTimeout(() => { log.push('resumed at', text.length); socket.resume() }, 50)
        return false
      }
    }
  })
  socket.on('data', () => { log.push('data') })
  socket.on('end', () => { log.push('end') })
  await closed(socket)
  server.close()
  return [...log, text]
}

async function refusedArguments (net: Net): Promise<unknown[]> {
  const server = net.createServer()
  return [
    thrown(() => net.connect({ port: 1, objectMode: true } as never)),
    thrown(() => net.connect({ port: 1, host: ['a'] } as never)),
    thrown(() => net.connect({ port: 1, host: 'a.invalid', hints: 4000 })),
    thrown(() => net.createServer('path' as never)),
    thrown(() => net.createServer(0 as never)),
    thrown(() => server.listen({})),
    thrown(() => server.listen({ host: 'localhost' })),
    thrown(() => server.listen({ port: false } as never)),
    thrown(() => server.listen(false as never)),
    thrown(() => server.listen({ port: 0, signal: 'no' } as never))
  ]
}

/** `listen({ signal })` closes the server when it aborts, also one aborted before; `close` takes anything for a callback. */
async function closesOnAbort (net: Net): Promise<unknown[]> {
  const log: unknown[] = []
  for (const before of [false, true]) {
    const controller = new AbortController()
    if (before) controller.abort()
    const server = net.createServer()
    const done = new Promise<void>((resolve) => { server.on('close', () => { resolve() }) })
    server.listen({ port: 0, host: '127.0.0.1', signal: controller.signal })
    controller.abort()
    await done
    log.push('closed', server.listening)
  }
  const server = net.createServer()
  await bound(server)
  log.push(thrown(() => server.close('not a function' as never)))
  return log
}

describe('net, beside Node', () => {
  for (const [name, run] of Object.entries({ calledWithoutNew, reconnects, writesAfterTheEnd, writesBeforeARefusal, readsIntoABuffer, refusedArguments, closesOnAbort })) {
    it(name, async () => {
      const node = await run(sides.node)
      expect(await run(sides.shim)).toEqual(node)
    })
  }
})

describe('http.Server, beside Node', () => {
  it('is a function, with or without new', async () => {
    const served = async (module: typeof nodeHttp): Promise<unknown[]> => {
      const Server = module.Server as unknown as (listener: nodeHttp.RequestListener) => nodeHttp.Server
      const server = Server((_request, response) => { response.end() })
      return [server instanceof module.Server, server.constructor === module.Server, server.listenerCount('request')]
    }
    expect(await served(shimHttp as unknown as typeof nodeHttp)).toEqual(await served(nodeHttp))
  })
})
