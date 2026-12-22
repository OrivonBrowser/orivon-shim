// What `server.close()` does to the connections already accepted, and a restart on the same port while they are
// open: the same program run against Node and against the shim over real loopback sockets. The bridge
// (tests/support/real-tcp-listen.ts) closes every accepted socket when its handle closes, as the browser does.

import nodeHttp from 'node:http'
import * as nodeNet from 'node:net'
import { describe, expect, it } from 'vitest'
import { Server as ShimServer } from '../server.js'
import { Server as ShimHttpServer, kListen } from '../../http/server.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

interface Served { listen: (port: number, host: string, callback: () => void) => unknown, close: (callback?: (error?: Error) => void) => unknown, address: () => unknown, on: (event: string, listener: () => void) => unknown, listening: boolean, getConnections: (callback: (error: Error | null, count: number) => void) => unknown }

const port = async (server: Served): Promise<number> => (server.address() as { port: number }).port
const listen = async (server: Served, at = 0): Promise<void> => { await new Promise<void>((resolve) => { server.listen(at, '127.0.0.1', resolve) }) }

async function graceful (make: (onConnection: (socket: nodeNet.Socket) => void) => Served): Promise<string[]> {
  const log: string[] = []
  let accepted!: nodeNet.Socket
  const server = make((socket) => { accepted = socket; socket.on('error', () => {}) })
  await listen(server)
  const at = await port(server)
  const client = nodeNet.connect(at, '127.0.0.1')
  client.on('data', (data) => log.push(`client got ${String(data)}`))
  client.on('end', () => log.push('client end'))
  await sleep(50)
  server.on('close', () => log.push('close'))
  server.close(() => log.push('callback'))
  server.close((error?: Error & { code?: string }) => log.push(`second ${String(error?.code)}`))
  log.push(`listening ${String(server.listening)} address ${JSON.stringify(server.address())}`)
  log.push(`connections ${String(await new Promise((resolve) => server.getConnections((_e, n) => resolve(n))))}`)
  const late = nodeNet.connect(at, '127.0.0.1')
  late.on('error', () => {})
  late.on('close', () => log.push('late connection ended'))
  await sleep(100)
  accepted.end('answer')
  await sleep(150)
  client.destroy()
  return log
}

describe('server.close() leaves open connections alone', () => {
  it('delivers the answer of a connection that is open, and closes once it ends, as Node does', async () => {
    const real = await graceful((onConnection) => nodeNet.createServer(onConnection) as unknown as Served)
    const shim = await graceful((onConnection) => new ShimServer(listenViaRealSocket(), {}, onConnection as never) as unknown as Served)
    // A connection made after close() is refused by Node; here the handle is still held for the open one, so it is
    // accepted by the system and closed at once. Both end it, at once.
    expect(shim).toEqual(real)
  })

  it('restarts an http server on the same port while a slow answer of the old one is in flight, as Node does', async () => {
    const run = async (make: (listener: (req: unknown, res: { end: (text: string) => void }) => void) => Served): Promise<unknown> => {
      const log: string[] = []
      const first = make((_req, res) => { setTimeout(() => res.end('old'), 200) })
      await listen(first)
      const at = await port(first)
      const get = async (): Promise<string> => await new Promise((resolve) => {
        nodeHttp.get({ port: at, host: '127.0.0.1', agent: false }, (res) => {
          let text = ''
          res.on('data', (data) => { text += String(data) })
          res.on('end', () => resolve(text))
        }).on('error', (error) => resolve(`error ${(error as { code?: string }).code ?? ''}`))
      })
      const slow = get()
      await sleep(60)
      first.on('close', () => log.push('first closed'))
      first.close()
      const second = make((_req, res) => res.end('new'))
      await listen(second, at)
      log.push('second listening')
      log.push(await get(), await slow)
      await sleep(30)
      second.close()
      return log
    }
    const real = await run((listener) => nodeHttp.createServer(listener as never) as unknown as Served)
    const listenFn = listenViaRealSocket()
    const shim = await run((listener) => new ShimHttpServer({ [kListen]: listenFn }, listener as never) as unknown as Served)
    expect(shim).toEqual(real)
  })
})
