// Two things a program sees below the protocol, beside Node's: the writes a socket that is not net's receives, and the
// `async_hooks` resources of a session, a stream, a ping and settings.

import * as nodeHooks from 'node:async_hooks'
import * as nodeHttp2 from 'node:http2'
import { duplexPair } from 'node:stream'
import { beforeAll, describe, expect, it } from 'vitest'
import * as shim from '../../polyfills/http2.js'
import * as shimHooks from '../../polyfills/async-hooks.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } }
})

/** Node's test-http2-padding-aligned: the length of each write, by the side that receives it. */
async function paddedWrites (http2: any): Promise<unknown> {
  const options = { paddingStrategy: http2.constants.PADDING_STRATEGY_ALIGNED }
  const server = http2.createServer(options)
  server.on('stream', (stream: any) => { stream.respond({ 'content-type': 'text/html', ':status': 200 }); stream.end('<h1>Hello World.</h1>') })
  const [clientSide, serverSide] = duplexPair()
  const toServer: number[] = []
  const toClient: number[] = []
  serverSide.on('data', (chunk) => toServer.push(chunk.length))
  clientSide.on('data', (chunk) => toClient.push(chunk.length))
  server.emit('connection', serverSide)
  const client = http2.connect('http://localhost:80', { ...options, createConnection: () => clientSide })
  const request = client.request({ ':path': '/a' })
  request.resume()
  await new Promise<void>((resolve) => { request.on('close', () => resolve()); request.end() })
  clientSide.destroy()
  return { toServer, toClient }
}

/** The http2 resources a ping and settings make, and the type each callback runs in. */
async function resources (http2: any, hooks: any): Promise<unknown> {
  const types = new Map<number, string>()
  const made = new Set<string>()
  const hook = hooks.createHook({ init: (id: number, type: string) => { if (type.startsWith('HTTP2')) { types.set(id, type); made.add(type) } } }).enable()
  try {
    const running = (): string => types.get(hooks.executionAsyncId()) ?? 'other'
    const server = http2.createServer()
    server.on('stream', (stream: any) => { stream.respond(); stream.end('x') })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const client = http2.connect(`http://127.0.0.1:${String((server.address() as { port: number }).port)}`)
    await new Promise((resolve) => client.once('connect', resolve))
    const ping = await new Promise<string>((resolve) => { client.ping(() => resolve(running())) })
    const settings = await new Promise<string>((resolve) => { client.settings({ enablePush: false }, () => resolve(running())) })
    const data = await new Promise<string>((resolve) => { const request = client.request(); request.once('data', () => resolve(running())) })
    client.close()
    server.close()
    return { made: [...made].sort(), ping, settings, data }
  } finally {
    hook.disable()
  }
}

describe('http2 below the protocol, beside Node', () => {
  it('writes each padded frame\'s parts to a socket that is not net\'s', async () => {
    expect(await paddedWrites(shim)).toEqual(await paddedWrites(nodeHttp2))
  })

  it('makes HTTP2SESSION, HTTP2STREAM, HTTP2PING and HTTP2SETTINGS resources, and runs their callbacks in them', async () => {
    expect(await resources(shim, shimHooks)).toEqual(await resources(nodeHttp2, nodeHooks))
  })
})
