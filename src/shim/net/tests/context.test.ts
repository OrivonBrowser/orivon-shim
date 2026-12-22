// Which context each handle's events are told in, as `node` 24.11.1 tells them: a socket the context it was made in, a
// server the one it listened in, an accepted TCP socket none, a datagram socket the one it was created in, and a
// write's callback its caller's. Every expectation below is what the same program reads on Node, except the callbacks of
// writes queued one behind another: Node gives the later ones the first's store, which here would be one request's data
// in another's on every write, since no write here completes at once.

import { describe, expect, it } from 'vitest'
import { AsyncLocalStorage } from '../../polyfills/async-hooks.js'
import { Server } from '../server.js'
import { createConnectFactory, type Socket } from '../socket.js'
import { Socket as DgramSocket } from '../dgram-socket.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { bindViaRealUdp } from '../../tests/support/real-udp-bridge.js'
import { createHttpModule } from '../../http/client.js'
import { createWebSocket } from '../../http/websocket.js'
import { closeBody, startWebSocketServer } from '../../tests/support/websocket-server.js'

const als = new AsyncLocalStorage<string>()
const connect = createConnectFactory(connectViaRealSocket())

function recorder (): { seen: string[], note: (what: string) => void } {
  const seen: string[] = []
  return { seen, note: (what) => { seen.push(`${what}: ${als.getStore() ?? '-'}`) } }
}

const pause = async (ms: number): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms))

async function listening (server: Server, store: string, port = 0): Promise<number> {
  await als.run(store, async () => await new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', resolve) }))
  return (server.address() as { port: number }).port
}

describe('net', () => {
  it('tells a server\'s connection where it listened, an accepted socket nowhere, and a client where it connected', async () => {
    const { seen, note } = recorder()
    const server = new Server(listenViaRealSocket())
    let peer!: Socket
    server.on('connection', (socket: Socket) => {
      peer = socket
      note('connection')
      socket.on('data', (chunk: Uint8Array) => { note('accepted data'); socket.write(chunk) })
      socket.on('close', () => note('accepted close'))
    })
    const port = await listening(server, 'listen')
    const client = als.run('connect', () => connect(port, '127.0.0.1', () => note('connected')))
    await new Promise<void>((resolve) => client.once('connect', resolve))
    client.on('data', () => note('client data'))
    client.on('close', () => note('client close'))
    await als.run('writer', async () => await new Promise<void>((resolve) => { client.write('hi', () => { note('write cb'); resolve() }) }))
    await pause(30)
    als.run('timeout', () => client.setTimeout(10, () => note('timeout')))
    await pause(40)
    await als.run('destroy', async () => await new Promise<void>((resolve) => { client.on('close', () => resolve()); client.destroy() }))
    await pause(30)
    const closed = new Promise<void>((resolve) => { server.close(() => { note('server close'); resolve() }) })
    peer.destroy()
    await closed

    expect(seen).toEqual(expect.arrayContaining([
      'connection: listen', 'accepted data: -', 'accepted close: -', 'connected: connect', 'client data: connect',
      'write cb: writer', 'timeout: timeout', 'client close: connect'
    ]))
  })

  it('tells the callbacks of writes queued together each in its caller\'s context', async () => {
    const { seen, note } = recorder()
    const server = new Server(listenViaRealSocket())
    server.on('connection', (socket: Socket) => { socket.resume(); socket.on('end', () => socket.end()) })
    const port = await listening(server, 'listen')
    const client = connect(port, '127.0.0.1')
    await new Promise<void>((resolve) => client.once('connect', resolve))
    await Promise.all(['a', 'b', 'c'].map(async (name) => await als.run(name, async () => await new Promise<void>((resolve) => { client.write(name, () => { note(`cb ${name}`); resolve() }) }))))
    await als.run('ender', async () => await new Promise<void>((resolve) => { client.end(() => { note('end cb'); resolve() }) }))
    // The stand-in's listener closes what it accepted with itself, so the connection ends first.
    await new Promise<void>((resolve) => { client.on('close', () => { resolve() }).resume() })
    server.close()

    expect(seen).toEqual(['cb a: a', 'cb b: b', 'cb c: c', 'end cb: ender'])
  })

  it('tells a server that listens again on a port in the context of that listen', async () => {
    const { seen, note } = recorder()
    const server = new Server(listenViaRealSocket())
    server.on('connection', (socket: Socket) => { note('connection'); socket.end() })
    const port = await listening(server, 'first')
    const held = connect(port, '127.0.0.1')
    held.on('error', () => {})
    await new Promise<void>((resolve) => server.once('connection', () => resolve()))
    server.close()
    await listening(server, 'second', port)
    connect(port, '127.0.0.1').on('error', () => {}).resume()
    await new Promise<void>((resolve) => server.once('connection', () => resolve()))
    held.destroy()
    server.close()

    expect(seen).toEqual(['connection: first', 'connection: second'])
  })
})

describe('dgram', () => {
  it('tells messages where the socket was created, and bind and send where they were called', async () => {
    const { seen, note } = recorder()
    const socket = als.run('create', () => new DgramSocket(bindViaRealUdp()))
    await als.run('bind', async () => await new Promise<void>((resolve) => { socket.bind(0, '127.0.0.1', () => { note('listening'); resolve() }) }))
    await als.run('send', async () => await new Promise<void>((resolve) => {
      socket.on('message', () => { note('message'); resolve() })
      socket.send('x', socket.address().port, '127.0.0.1', () => note('send cb'))
    }))
    await als.run('close', async () => await new Promise<void>((resolve) => { socket.close(() => { note('close'); resolve() }) }))

    expect([...seen].sort()).toEqual(['close: close', 'listening: bind', 'message: create', 'send cb: send'])
  })
})

describe('WebSocket', () => {
  it('tells its events where the socket was made, not where it was used', async () => {
    const peer = await startWebSocketServer((other) => {
      other.send(1, 'hello')
      void other.waitForFrames(1).then(() => { other.send(8, closeBody(1000)); other.socket.end() })
    })
    const { request } = createHttpModule({ connect: connectViaRealSocket(), defaultPort: 80 })
    const WebSocket = createWebSocket({ http: request, https: request })
    const { seen, note } = recorder()
    const socket = als.run('made', () => new WebSocket(`ws://127.0.0.1:${String(peer.port)}/`))
    await new Promise<void>((resolve) => {
      socket.onopen = () => note('open')
      socket.onmessage = () => { note('message'); als.run('closer', () => socket.close()) }
      socket.onclose = () => { note('close'); resolve() }
    })
    await peer.close()

    expect(seen).toEqual(['open: made', 'message: made', 'close: made'])
  })
})
