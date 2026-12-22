// `captureRejections` on `net.Server` and `http.Server`, and `pauseOnConnect`, the same program run against Node and
// against the shim over real loopback sockets.

import nodeHttp from 'node:http'
import * as nodeNet from 'node:net'
import { EventEmitter } from '../../polyfills/events.js'
import { EventEmitter as NodeEmitter } from 'node:events'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Server as ShimServer } from '../server.js'
import { Server as ShimHttpServer, kListen } from '../../http/server.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

const emitters = [EventEmitter, NodeEmitter] as unknown as Array<{ captureRejections: boolean }>

beforeAll(() => { for (const emitter of emitters) emitter.captureRejections = true })
afterAll(() => { for (const emitter of emitters) emitter.captureRejections = false })

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
const listen = async (server: nodeNet.Server): Promise<number> => {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return (server.address() as nodeNet.AddressInfo).port
}

async function rejectedConnection (server: nodeNet.Server): Promise<string[]> {
  const log: string[] = []
  server.on('error', (error) => log.push(`server ${error.message}`))
  server.on('connection', (socket) => { socket.on('error', (error) => log.push(`socket ${error.message}`)); return Promise.reject(new Error('boom')) as never })
  const client = nodeNet.connect(await listen(server), '127.0.0.1')
  client.on('error', () => {})
  client.resume()
  await new Promise((resolve) => client.once('close', resolve))
  await sleep(20)
  server.close()
  return log
}

async function rejectedRequest (server: nodeNet.Server): Promise<unknown[]> {
  server.on('request', async (_request: unknown, response: { setHeader: (name: string, value: string) => void }) => {
    response.setHeader('x-leak', 'yes')
    throw new Error('boom')
  })
  const port = await listen(server)
  return await new Promise((resolve) => {
    nodeHttp.get({ port, host: '127.0.0.1', agent: false }, (response) => {
      let body = ''
      response.on('data', (data) => { body += String(data) })
      response.on('end', () => { server.close(); resolve([response.statusCode, body, response.headers['x-leak']]) })
    })
  })
}

async function paused (server: nodeNet.Server): Promise<unknown[]> {
  const log: unknown[] = []
  const done = new Promise<void>((resolve) => {
    server.on('connection', (socket: nodeNet.Socket) => {
      setTimeout(() => {
        log.push(socket.isPaused(), socket.bytesRead, socket.readableLength)
        socket.on('data', (data) => { log.push(String(data), socket.bytesRead); socket.destroy(); resolve() })
        socket.resume()
      }, 100)
    })
  })
  const client = nodeNet.connect(await listen(server), '127.0.0.1', () => client.write('hello'))
  client.on('error', () => {})
  await done
  client.destroy()
  server.close()
  return log
}

describe('a server, beside Node', () => {
  it('ends the socket of a connection listener that rejects', async () => {
    const real = await rejectedConnection(nodeNet.createServer())
    expect(await rejectedConnection(new ShimServer(listenViaRealSocket()) as unknown as nodeNet.Server)).toEqual(real)
  })

  it('answers 500 for a request listener that rejects', async () => {
    const real = await rejectedRequest(nodeHttp.createServer())
    expect(await rejectedRequest(new ShimHttpServer({ [kListen]: listenViaRealSocket() }) as unknown as nodeNet.Server)).toEqual(real)
  })

  it('reads nothing from a socket accepted paused until it is resumed', async () => {
    const real = await paused(nodeNet.createServer({ pauseOnConnect: true }))
    expect(await paused(new ShimServer(listenViaRealSocket(), { pauseOnConnect: true } as never) as unknown as nodeNet.Server)).toEqual(real)
  })
})
