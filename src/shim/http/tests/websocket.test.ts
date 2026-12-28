// http.WebSocket against a WebSocket server of Node's own (tests/support/websocket-server.ts, over `node:http`'s
// `upgrade` event), through the http client of this package over a real loopback socket. The server writes any
// frame the protocol forbids and reads each frame the client sends unmasked, so every case holds a byte or an event
// the RFC and Node's WebSocket call for; the cases of "matches Node" run Node's own WebSocket on the same arguments.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Duplex } from 'node:stream'
import { createHttpModule } from '../client.js'
import { createWebSocket } from '../websocket.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { closeBody, startWebSocketServer, type HandshakeAnswer, type Peer, type TestServer } from '../../tests/support/websocket-server.js'
import { OPCODE } from '../websocket-frames.js'
import type { NetDialFn } from '../../net/socket.js'
import type { TcpSocket } from '../../../contracts/handles.js'

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

const servers: TestServer[] = []
const sockets: WebSocket[] = []
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.onerror = ws.onclose = null
  for (const server of servers.splice(0)) await server.close()
})

async function serve (onPeer?: (peer: Peer) => void, answer?: HandshakeAnswer | ((headers: Record<string, unknown>) => HandshakeAnswer)): Promise<TestServer> {
  const server = await startWebSocketServer(onPeer, answer as HandshakeAnswer)
  servers.push(server)
  return server
}

/** A WebSocket class over two real-socket clients, which record what each dialed. */
function classOver (plain: NetDialFn = connectViaRealSocket(), secure: NetDialFn = connectViaRealSocket()): typeof WebSocket {
  const http = createHttpModule({ connect: plain, defaultPort: 80 })
  const https = createHttpModule({ connect: secure, defaultPort: 443, protocol: 'https:' })
  return createWebSocket({ http: http.request, https: https.request })
}

/** A dial that connects after `delay` ms and then says nothing, as a server that takes the connection and never answers. */
function silentDial (delay = 0): NetDialFn {
  return async ({ host, port }) => {
    if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay))
    let release!: () => void
    const closed = new Promise<void>((resolve) => { release = resolve })
    const tcp: TcpSocket = {
      id: 'silent-socket',
      closed,
      close: async () => { release() },
      readable: new ReadableStream<Uint8Array>({ cancel: () => { release() } }),
      writable: new WritableStream<Uint8Array>({ abort: () => { release() } }),
      remoteAddress: host,
      remotePort: port,
      localAddress: '127.0.0.1',
      localPort: 1,
      setNoDelay: async () => {},
      setKeepAlive: async () => {}
    }
    return tcp
  }
}

const WS = classOver()

function open (server: TestServer, path = '/chat?x=1', ...rest: unknown[]): WebSocket {
  const ws = new (WS as unknown as new (...args: unknown[]) => WebSocket)(`ws://127.0.0.1:${server.port}${path}`, ...rest)
  sockets.push(ws)
  return ws
}

/** What a socket does, in order, as one line per event, with the readyState each event saw. */
function watch (ws: WebSocket): { log: string[], messages: unknown[], errors: ErrorEvent[], closed: Promise<CloseEvent>, opened: Promise<void> } {
  const log: string[] = []
  const messages: unknown[] = []
  const errors: ErrorEvent[] = []
  ws.addEventListener('open', () => log.push(`open@${ws.readyState}`))
  ws.addEventListener('message', (event) => { messages.push((event as MessageEvent).data); log.push('message') })
  ws.addEventListener('error', (event) => { errors.push(event as ErrorEvent); log.push(`error@${ws.readyState}`) })
  const closed = new Promise<CloseEvent>((resolve) => {
    ws.addEventListener('close', (event) => { const close = event as CloseEvent; log.push(`close@${ws.readyState} ${close.code} ${String(close.wasClean)} ${JSON.stringify(close.reason)}`); resolve(close) })
  })
  const opened = new Promise<void>((resolve) => ws.addEventListener('open', () => resolve()))
  return { log, messages, errors, closed, opened }
}

/** Opens a socket to a server that runs `onPeer` on its connection, and waits until it is open. */
async function connected (onPeer: (peer: Peer) => void = () => {}, ...args: unknown[]): Promise<{ ws: WebSocket, peer: Promise<Peer>, seen: ReturnType<typeof watch>, server: TestServer }> {
  let resolvePeer!: (peer: Peer) => void
  const peer = new Promise<Peer>((resolve) => { resolvePeer = resolve })
  const server = await serve((connection) => { resolvePeer(connection); onPeer(connection) })
  const ws = open(server, '/chat?x=1', ...args)
  const seen = watch(ws)
  await seen.opened
  return { ws, peer, seen, server }
}

describe('the constructor', () => {
  it('reads http and https as ws and wss, drops a default port, and gives the URL as the URL standard writes it', () => {
    const urls = (input: unknown): string => new (WS as unknown as new (url: unknown) => WebSocket)(input).url
    expect(urls('http://127.0.0.1:1/a b?q=1 2')).toBe('ws://127.0.0.1:1/a%20b?q=1%202')
    expect(urls('https://127.0.0.1:1/')).toBe('wss://127.0.0.1:1/')
    expect(urls('WSS://EXAMPLE.com:443/')).toBe('wss://example.com/')
    expect(urls('ws://example.com:80/x')).toBe('ws://example.com/x')
    expect(urls('ws://[::1]:1/')).toBe('ws://[::1]:1/')
    expect(urls(new URL('ws://127.0.0.1:1/o'))).toBe('ws://127.0.0.1:1/o')
    expect(urls('ws://u:p@127.0.0.1:1/c')).toBe('ws://u:p@127.0.0.1:1/c')
  })

  it.each<[string, unknown[], string, string]>([
    ['no argument', [], 'TypeError', 'WebSocket constructor: 1 argument required, but 0 found.'],
    ['a relative URL', ['/x'], 'SyntaxError', 'TypeError: Invalid URL'],
    ['a number', [5], 'SyntaxError', 'TypeError: Invalid URL'],
    ['a port out of range', ['ws://a:99999'], 'SyntaxError', 'TypeError: Invalid URL'],
    ['another scheme', ['ftp://a'], 'SyntaxError', 'expected a ws: or wss: url'],
    ['a fragment', ['ws://a/#f'], 'SyntaxError', 'hash'],
    ['an empty fragment', ['ws://a/#'], 'SyntaxError', 'hash'],
    ['a repeated protocol', ['ws://a', ['p', 'p']], 'SyntaxError', 'Invalid Sec-WebSocket-Protocol value'],
    ['a protocol that is not a token', ['ws://a', 'bad token'], 'SyntaxError', 'Invalid Sec-WebSocket-Protocol value'],
    ['an empty protocol', ['ws://a', ['']], 'SyntaxError', 'Invalid Sec-WebSocket-Protocol value']
  ])('refuses %s as Node does', (_name, args, name, message) => {
    let thrown: unknown
    try { new (WS as unknown as new (...a: unknown[]) => WebSocket)(...args) } catch (error) { thrown = error }
    expect((thrown as Error).name).toBe(name)
    expect((thrown as Error).message).toBe(message)
    if (name === 'SyntaxError') expect(thrown).toBeInstanceOf(DOMException)
  })

  it('is a class: not callable, an EventTarget, with Node\'s name, length and tag', () => {
    expect(() => (WS as unknown as (url: string) => unknown)('ws://a')).toThrow(TypeError)
    const ws = new WS('ws://127.0.0.1:1/')
    sockets.push(ws)
    ws.onerror = () => {}
    expect(ws).toBeInstanceOf(EventTarget)
    expect([WS.name, WS.length, Object.prototype.toString.call(ws)]).toEqual(['WebSocket', 1, '[object WebSocket]'])
  })

  it('has the four state constants on the class and on every instance, read-only', () => {
    const ws = new WS('ws://127.0.0.1:1/')
    sockets.push(ws)
    ws.onerror = () => {}
    for (const holder of [WS, ws] as unknown as Array<Record<string, number>>) {
      expect([holder.CONNECTING, holder.OPEN, holder.CLOSING, holder.CLOSED]).toEqual([0, 1, 2, 3])
      expect(() => { holder.OPEN = 9 }).toThrow(TypeError)
      expect(holder.OPEN).toBe(1)
    }
  })

  it('starts out connecting, with Node\'s defaults', () => {
    const ws = new WS('ws://127.0.0.1:1/')
    sockets.push(ws)
    ws.onerror = () => {}
    expect([ws.readyState, ws.binaryType, ws.bufferedAmount, ws.protocol, ws.extensions]).toEqual([0, 'blob', 0, '', ''])
    expect([ws.onopen, ws.onerror === null, ws.onmessage, ws.onclose]).toEqual([null, false, null, null])
  })

  it('has read-only attributes, and an accessor read off another object is an illegal invocation', () => {
    const ws = new WS('ws://127.0.0.1:1/')
    sockets.push(ws)
    ws.onerror = () => {}
    expect(() => { (ws as unknown as Record<string, unknown>).readyState = 3 }).toThrow(TypeError)
    for (const name of ['readyState', 'url', 'protocol', 'extensions', 'bufferedAmount', 'binaryType', 'onopen']) {
      const getter = Object.getOwnPropertyDescriptor(WS.prototype, name)?.get as () => unknown
      let thrown: unknown
      try { getter.call({}) } catch (error) { thrown = error }
      expect(thrown, name).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_THIS', message: 'Illegal invocation' })
    }
  })

  it('takes a binaryType of blob or arraybuffer, and any other value sets blob, as Node does', () => {
    const ws = new WS('ws://127.0.0.1:1/')
    sockets.push(ws)
    ws.onerror = () => {}
    ws.binaryType = 'arraybuffer'
    expect(ws.binaryType).toBe('arraybuffer')
    ws.binaryType = 'bogus' as BinaryType
    expect(ws.binaryType).toBe('blob')
    ws.binaryType = 'arraybuffer'
    ws.binaryType = 'blob'
    expect(ws.binaryType).toBe('blob')
  })

  it('reads every kind of value into the same binaryType as Node\'s own WebSocket', () => {
    const values: unknown[] = ['arraybuffer', 'bogus', 'ARRAYBUFFER', new String('arraybuffer'), { toString: () => 'arraybuffer' }, 5, null, undefined, 'blob']
    const read = (Class: new (url: string) => WebSocket): string[] => values.map((value) => {
      const ws = new Class('ws://127.0.0.1:1/')
      sockets.push(ws)
      ws.onerror = () => {}
      ws.binaryType = 'arraybuffer'
      ws.binaryType = value as BinaryType
      return ws.binaryType
    })
    expect(read(WS as unknown as new (url: string) => WebSocket)).toEqual(read(globalThis.WebSocket as unknown as new (url: string) => WebSocket))
  })
})

describe('the opening handshake', () => {
  it('is a GET with the headers RFC 6455 asks for and no extension offered, to the path and query of the URL', async () => {
    const { server, ws } = await connected()
    const { headers, url } = server.requests[0] as TestServer['requests'][number]
    expect(url).toBe('/chat?x=1')
    expect(headers).toMatchObject({ host: `127.0.0.1:${server.port}`, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13' })
    expect(Buffer.from(String(headers['sec-websocket-key']), 'base64')).toHaveLength(16)
    expect(headers['sec-websocket-extensions']).toBeUndefined()
    expect(headers['sec-websocket-protocol']).toBeUndefined()
    expect(headers.origin).toBeUndefined()
    expect(ws.extensions).toBe('')
  })

  it('uses a new key for each connection', async () => {
    const server = await serve()
    const first = open(server)
    const second = open(server)
    await Promise.all([watch(first).opened, watch(second).opened])
    expect(new Set(server.requests.map((request) => request.headers['sec-websocket-key'])).size).toBe(2)
  })

  it('offers the protocols, in order, and reports the one the server chose', async () => {
    const server = await serve(() => {}, { protocol: 'b' })
    const ws = open(server, '/', ['a', 'b'])
    await watch(ws).opened
    expect(server.requests[0]?.headers['sec-websocket-protocol']).toBe('a, b')
    expect(ws.protocol).toBe('b')
  })

  it('takes a single protocol, a list, or an options object with `protocols`', async () => {
    const server = await serve()
    const forms: unknown[][] = [['p1'], [['p1', 'p2']], [{ protocols: ['p1', 'p2'] }], [{ protocols: 'p1' }], [undefined], [null], [[]]]
    const expected = ['p1', 'p1, p2', 'p1, p2', 'p1', undefined, undefined, undefined]
    for (const form of forms) await watch(open(server, '/', ...form)).opened
    expect(server.requests.map((request) => request.headers['sec-websocket-protocol'])).toEqual(expected)
  })

  it('has protocol "" when the server chose none of those offered', async () => {
    const server = await serve()
    const ws = open(server, '/', ['a'])
    await watch(ws).opened
    expect(ws.protocol).toBe('')
  })

  it('sends the headers option, except the ones the handshake owns', async () => {
    const server = await serve()
    const ws = open(server, '/', { headers: { 'X-Token': 'abc', Host: 'other.example', Connection: 'close', 'Sec-WebSocket-Key': 'AAAAAAAAAAAAAAAAAAAAAA==' } })
    await watch(ws).opened
    const headers = server.requests[0]?.headers ?? {}
    expect(headers['x-token']).toBe('abc')
    expect(headers.host).toBe(`127.0.0.1:${server.port}`)
    expect(headers.connection).toBe('Upgrade')
    expect(headers['sec-websocket-key']).not.toBe('AAAAAAAAAAAAAAAAAAAAAA==')
  })

  describe('headers', () => {
    const options = {
      headers: {
        'User-Agent': 'mine', Accept: 'text/x', 'Accept-Encoding': 'identity', Pragma: 'p', 'Cache-Control': 'max-age=1', 'Accept-Language': 'it',
        'Sec-Fetch-Mode': 'cors', Origin: 'https://o.example', Host: 'other.example', 'X-Token': 'abc'
      }
    }

    /** What a server of Node's own received from `Class`: every header but the two that differ by design (the key, and the extension offer). */
    async function received (Class: new (url: string, options?: unknown) => WebSocket, given: unknown): Promise<Record<string, unknown>> {
      const server = await serve()
      const ws = new Class(`ws://127.0.0.1:${server.port}/`, given)
      sockets.push(ws)
      await watch(ws).opened
      const { 'sec-websocket-key': _key, 'sec-websocket-extensions': _extensions, ...rest } = server.requests[0]?.headers ?? {}
      return { ...rest, host: rest.host === `127.0.0.1:${server.port}` ? 'the server' : rest.host, connection: String(rest.connection).toLowerCase() }
    }

    it('the app\'s own win over the defaults, and the handshake\'s own over the app\'s', async () => {
      const sent = await received(WS as unknown as new (url: string, options?: unknown) => WebSocket, options)
      expect(sent).toMatchObject({
        'user-agent': 'mine', accept: 'text/x', 'accept-encoding': 'identity', pragma: 'p', 'cache-control': 'max-age=1', 'accept-language': 'it',
        origin: 'https://o.example', 'x-token': 'abc', 'sec-fetch-mode': 'websocket', host: 'the server', connection: 'upgrade', upgrade: 'websocket'
      })
    })

    it.each([['none', undefined], ['the app\'s own', options]])('sends the headers Node\'s own WebSocket does for %s', async (_name, given) => {
      const mine = await received(WS as unknown as new (url: string, options?: unknown) => WebSocket, given)
      const node = await received(globalThis.WebSocket as unknown as new (url: string, options?: unknown) => WebSocket, given)
      expect(mine).toEqual(node)
    })
  })

  it('sends no Authorization for a user in the URL, as Node does not', async () => {
    const server = await serve()
    const ws = new (WS as unknown as new (url: string) => WebSocket)(`ws://user:pass@127.0.0.1:${server.port}/`)
    sockets.push(ws)
    await watch(ws).opened
    expect(server.requests[0]?.headers.authorization).toBeUndefined()
  })

  it('goes through the plain client for ws: and through the secure one for wss:, to the port of the URL or the scheme\'s', async () => {
    const plain: Array<{ host: string, port: number }> = []
    const secure: Array<{ host: string, port: number }> = []
    const Class = classOver(connectViaRealSocket(plain), connectViaRealSocket(secure))
    const server = await serve()
    for (const scheme of ['ws', 'wss']) {
      const ws = new Class(`${scheme}://127.0.0.1:${server.port}/`)
      sockets.push(ws)
      await watch(ws).opened
    }
    expect(plain).toEqual([{ host: '127.0.0.1', port: server.port }])
    expect(secure).toEqual([{ host: '127.0.0.1', port: server.port }])
    // A URL with no port dials the scheme's own.
    const refused = (): NetDialFn => async () => { throw new Error('stop') }
    const dialed: number[] = []
    const Probe = classOver(async ({ port }) => { dialed.push(port); throw new Error('stop') }, async ({ port }) => { dialed.push(port); throw new Error('stop') })
    for (const url of ['ws://127.0.0.1/', 'wss://127.0.0.1/']) { const ws = new Probe(url); sockets.push(ws); ws.onerror = () => {} }
    await vi.waitFor(() => expect(dialed).toEqual([80, 443]))
    void refused
  })

  it('brackets an IPv6 host in Host and dials it without the brackets', async () => {
    const dialed: Array<{ host: string, port: number }> = []
    const Class = classOver(async (target) => { dialed.push(target); throw new Error('stop') })
    const ws = new Class('ws://[::1]:8080/p')
    sockets.push(ws)
    ws.onerror = () => {}
    await vi.waitFor(() => expect(dialed).toMatchObject([{ host: '::1', port: 8080 }]))
  })
})

describe('a handshake that does not open the connection', () => {
  async function failing (answer: HandshakeAnswer | ((headers: Record<string, unknown>) => HandshakeAnswer), options: { protocols?: string[] } = {}): Promise<ReturnType<typeof watch>> {
    const server = await serve(() => {}, answer)
    const ws = open(server, '/', ...(options.protocols === undefined ? [] : [options.protocols]))
    const seen = watch(ws)
    await seen.closed
    return seen
  }

  it.each<[string, HandshakeAnswer, string | RegExp]>([
    ['a wrong accept hash', { accept: 'x'.repeat(28) }, /Sec-WebSocket-Accept/],
    ['no Upgrade header', { omit: ['upgrade'] }, /./],
    // As Node's own request: a 101 that does not say `Connection: upgrade` is a response, not an upgrade.
    ['no Connection header', { omit: ['connection'] }, /Connection: Upgrade/],
    ['an extension nobody asked for', { extensions: 'permessage-deflate' }, /Sec-WebSocket-Extensions/],
    ['a status of 200', { status: '200 OK' }, /Unexpected server response: 200/],
    ['a status of 403', { status: '403 Forbidden' }, /Unexpected server response: 403/]
  ])('%s: `error`, then `close` with 1006 and not clean, both seen as closed', async (_name, answer, message) => {
    const seen = await failing(answer)
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
    expect(seen.errors[0]?.error).toBeInstanceOf(TypeError)
    expect((seen.errors[0]?.error as Error).message).toMatch(message)
  })

  it('a protocol that was not offered', async () => {
    const seen = await failing({ protocol: 'c' }, { protocols: ['a', 'b'] })
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
    expect((seen.errors[0]?.error as Error).message).toMatch(/Sec-WebSocket-Protocol/)
  })

  it('a protocol when none was offered', async () => {
    const seen = await failing({ protocol: 'c' })
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
  })

  it('a refused connection carries the error that refused it as `cause`', async () => {
    const denied = Object.assign(new Error('the site holds no net grant'), { name: 'OrivonError', code: 'denied' })
    const Class = classOver(async () => { throw denied })
    const ws = new Class('ws://127.0.0.1:9/')
    sockets.push(ws)
    const seen = watch(ws)
    await seen.closed
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
    expect((seen.errors[0]?.error as { cause?: { code?: string, orivonCode?: string } }).cause).toMatchObject({ code: 'EACCES', orivonCode: 'denied' })
  })

  it('a port nothing listens on', async () => {
    const server = await startWebSocketServer()
    const port = server.port
    await server.close()
    const ws = new WS(`ws://127.0.0.1:${port}/`)
    sockets.push(ws)
    const seen = watch(ws)
    await seen.closed
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
  })

  it('a request that cannot be made (an invalid host) fails the same way, after the constructor returns', async () => {
    const Class = createWebSocket({ http: () => { throw new TypeError('no request') }, https: () => { throw new TypeError('no request') } })
    const ws = new Class('ws://127.0.0.1:1/')
    sockets.push(ws)
    const seen = watch(ws)
    expect(ws.readyState).toBe(0)
    await seen.closed
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
  })

  it.each(['ws://127.0.0.1:0/', 'wss://127.0.0.1:0/', 'ws://[::1]:0/'])('%s is refused as a dial of port 0 is, and nothing dials the scheme\'s own port', async (url) => {
    const dialed: number[] = []
    const dial: NetDialFn = async ({ port }) => { dialed.push(port); throw new Error('stop') }
    const Class = classOver(dial, dial)
    const ws = new Class(url)
    sockets.push(ws)
    const seen = watch(ws)
    await seen.closed
    expect(dialed).toEqual([])
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
    expect((seen.errors[0]?.error as { cause?: { code?: string } }).cause?.code).toBe('ECONNREFUSED')
    const node = new (globalThis.WebSocket as unknown as new (url: string) => WebSocket)(url)
    const nodeSeen = watch(node)
    await nodeSeen.closed
    expect(nodeSeen.log).toEqual(seen.log)
  })

  it('close() while connecting leaves it closing at once, and ends as a failed connection', async () => {
    const server = await serve()
    const ws = open(server)
    const seen = watch(ws)
    ws.close()
    expect(ws.readyState).toBe(2)
    await seen.closed
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
    expect(server.peers).toHaveLength(0)
  })

  it('close() while connecting still checks its arguments', () => {
    const ws = new WS('ws://127.0.0.1:1/')
    sockets.push(ws)
    ws.onerror = () => {}
    expect(() => ws.close(1)).toThrow(expect.objectContaining({ name: 'InvalidAccessError' }))
    expect(ws.readyState).toBe(0)
  })
})

describe('messages the server sends', () => {
  it('delivers text, decoded, with the fields of a MessageEvent', async () => {
    const { seen, server } = await connected((peer) => { peer.send(OPCODE.text, 'héllo') })
    await vi.waitFor(() => expect(seen.messages).toEqual(['héllo']))
    const ws = sockets[0] as WebSocket
    let event: MessageEvent | undefined
    ws.addEventListener('message', (e) => { event = e as MessageEvent })
    ;(await server.peers[0]?.send(OPCODE.text, 'x'))
    await vi.waitFor(() => expect(event).toBeDefined())
    expect(event).toBeInstanceOf(Event)
    expect(event).toBeInstanceOf(MessageEvent)
    expect(event).toMatchObject({ type: 'message', data: 'x', origin: `ws://127.0.0.1:${server.port}`, lastEventId: '', source: null, ports: [] })
  })

  it('delivers binary as a Blob by default, and as an ArrayBuffer of exactly its bytes for binaryType arraybuffer', async () => {
    const { ws, peer, seen } = await connected()
    const server = await peer
    server.send(OPCODE.binary, Uint8Array.of(1, 2, 3))
    await vi.waitFor(() => expect(seen.messages).toHaveLength(1))
    const blob = seen.messages[0] as Blob
    expect(blob).toBeInstanceOf(Blob)
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([1, 2, 3])
    ws.binaryType = 'arraybuffer'
    server.send(OPCODE.binary, Uint8Array.of(4, 5))
    await vi.waitFor(() => expect(seen.messages).toHaveLength(2))
    const buffer = seen.messages[1] as ArrayBuffer
    expect(buffer).toBeInstanceOf(ArrayBuffer)
    expect(Array.from(new Uint8Array(buffer))).toEqual([4, 5])
  })

  it('delivers an empty text and an empty binary message', async () => {
    const { ws, peer, seen } = await connected()
    ws.binaryType = 'arraybuffer'
    const server = await peer
    server.send(OPCODE.text, '')
    server.send(OPCODE.binary, '')
    await vi.waitFor(() => expect(seen.messages).toHaveLength(2))
    expect(seen.messages[0]).toBe('')
    expect((seen.messages[1] as ArrayBuffer).byteLength).toBe(0)
  })

  it('drops a byte order mark off a text message, as Node does', async () => {
    const { peer, seen } = await connected()
    const server = await peer
    server.send(OPCODE.text, Buffer.from([0xef, 0xbb, 0xbf, 0x61]))
    await vi.waitFor(() => expect(seen.messages).toEqual(['a']))
  })

  it('delivers messages the server sent in the same chunk as its handshake answer, after `open`', async () => {
    const after = Buffer.concat([Buffer.from([0x81, 2]), Buffer.from('hi')])
    const server = await serve(() => {}, { after })
    const ws = open(server)
    const seen = watch(ws)
    await vi.waitFor(() => expect(seen.messages).toEqual(['hi']))
    expect(seen.log).toEqual(['open@1', 'message'])
  })

  it('puts a message sent in parts together, with a ping between them answered by a pong', async () => {
    const { peer, seen } = await connected()
    const server = await peer
    server.send(OPCODE.text, 'hel', { fin: false })
    server.send(OPCODE.ping, 'ping1')
    server.send(OPCODE.continuation, 'lo ', { fin: false })
    server.send(OPCODE.continuation, 'world')
    await vi.waitFor(() => expect(seen.messages).toEqual(['hello world']))
    expect(server.frames.map((frame) => [frame.opcode, text(frame.payload)])).toEqual([[OPCODE.pong, 'ping1']])
  })

  it('puts a binary message in many parts together', async () => {
    const { ws, peer, seen } = await connected()
    ws.binaryType = 'arraybuffer'
    const server = await peer
    server.send(OPCODE.binary, Uint8Array.of(1, 2), { fin: false })
    for (let i = 0; i < 5; i++) server.send(OPCODE.continuation, Uint8Array.of(10 + i), { fin: false })
    server.send(OPCODE.continuation, Uint8Array.of(99))
    await vi.waitFor(() => expect(seen.messages).toHaveLength(1))
    expect(Array.from(new Uint8Array(seen.messages[0] as ArrayBuffer))).toEqual([1, 2, 10, 11, 12, 13, 14, 99])
  })

  it('reads a frame that arrives a byte at a time', async () => {
    const { peer, seen } = await connected()
    const server = await peer
    const bytes = Buffer.concat([Buffer.from([0x81, 126, 0x01, 0x2c]), Buffer.from('z'.repeat(300))])
    for (const byte of bytes) { server.raw(Buffer.from([byte])); await sleep(0) }
    await vi.waitFor(() => expect(seen.messages).toEqual(['z'.repeat(300)]))
  })

  it('delivers a message of 70000 bytes (the 8-byte length form)', async () => {
    const { ws, peer, seen } = await connected()
    ws.binaryType = 'arraybuffer'
    const server = await peer
    server.send(OPCODE.binary, Buffer.alloc(70000, 7))
    await vi.waitFor(() => expect(seen.messages).toHaveLength(1))
    expect(new Uint8Array(seen.messages[0] as ArrayBuffer).every((byte) => byte === 7)).toBe(true)
    expect((seen.messages[0] as ArrayBuffer).byteLength).toBe(70000)
  })

  it('answers each ping with a pong carrying the same bytes, and ignores a pong', async () => {
    const { peer } = await connected()
    const server = await peer
    server.send(OPCODE.ping, '')
    server.send(OPCODE.pong, 'unasked')
    server.send(OPCODE.ping, 'x'.repeat(125))
    const frames = await server.waitForFrames(2)
    expect(frames.map((frame) => [frame.opcode, frame.masked, frame.payload.length])).toEqual([[OPCODE.pong, true, 0], [OPCODE.pong, true, 125]])
  })

  it('does not deliver a message once close() was called, though the server sends one', async () => {
    const { ws, peer, seen } = await connected()
    const server = await peer
    ws.close(1000)
    server.send(OPCODE.text, 'late')
    await server.waitForFrames(1)
    await sleep(30)
    expect(seen.messages).toEqual([])
  })

  it('a listener of `message` that closes the socket stops the delivery of the next message in the same chunk', async () => {
    const { ws, peer, seen } = await connected()
    const server = await peer
    ws.addEventListener('message', () => ws.close())
    server.raw(Buffer.concat([Buffer.from([0x81, 1, 0x61]), Buffer.from([0x81, 1, 0x62])]))
    await vi.waitFor(() => expect(ws.readyState).toBe(2))
    await sleep(20)
    expect(seen.messages).toEqual(['a'])
  })
})

describe('what the client sends', () => {
  it('masks every frame, sends text as UTF-8 and bytes as binary, and keeps the order whatever the kind', async () => {
    const { ws, peer } = await connected()
    const server = await peer
    const view = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])
    ws.send('héllo')
    ws.send(new Blob(['blob']))
    ws.send('after the blob')
    ws.send(view.subarray(2, 5))
    ws.send(new Uint8Array([9, 8]).buffer)
    ws.send(new DataView(new ArrayBuffer(2)))
    ws.send(5 as unknown as string)
    const frames = await server.waitForFrames(7)
    expect(frames.every((frame) => frame.masked && frame.fin && frame.rsv === 0)).toBe(true)
    expect(frames.map((frame) => frame.opcode)).toEqual([OPCODE.text, OPCODE.binary, OPCODE.text, OPCODE.binary, OPCODE.binary, OPCODE.binary, OPCODE.text])
    expect(frames.map((frame) => Array.from(frame.payload))).toEqual([
      Array.from(Buffer.from('héllo')), Array.from(Buffer.from('blob')), Array.from(Buffer.from('after the blob')), [2, 3, 4], [9, 8], [0, 0], [0x35]
    ])
  })

  it('sends what a buffer held when send() was called, whatever is written into it afterwards', async () => {
    const { ws, peer } = await connected()
    const server = await peer
    const bytes = new Uint8Array([1, 2, 3])
    ws.send(bytes)
    bytes.fill(9)
    const frames = await server.waitForFrames(1)
    expect(Array.from(frames[0]?.payload ?? [])).toEqual([1, 2, 3])
  })

  it('sends a message of 300 and of 70000 bytes in the length forms the protocol has for them', async () => {
    const { ws, peer } = await connected()
    const server = await peer
    ws.send(new Uint8Array(300).fill(3))
    ws.send(new Uint8Array(70000).fill(4))
    const frames = await server.waitForFrames(2)
    expect(frames.map((frame) => [frame.payload.length, frame.payload[0], frame.payload.at(-1)])).toEqual([[300, 3, 3], [70000, 4, 4]])
  })

  it('counts a message in bufferedAmount until it is written', async () => {
    const { ws, peer } = await connected()
    const server = await peer
    ws.send('abc')
    ws.send(new Uint8Array(10))
    expect(ws.bufferedAmount).toBe(13)
    await server.waitForFrames(2)
    await vi.waitFor(() => expect(ws.bufferedAmount).toBe(0))
  })

  it('counts a Blob in bufferedAmount from the call, and the data behind it too', async () => {
    const { ws, peer } = await connected()
    const server = await peer
    ws.send(new Blob(['12345']))
    ws.send('ab')
    expect(ws.bufferedAmount).toBe(7)
    await server.waitForFrames(2)
    await vi.waitFor(() => expect(ws.bufferedAmount).toBe(0))
  })

  it('throws InvalidStateError for a send while connecting, and TypeError for no argument or a Symbol', async () => {
    const server = await serve()
    const ws = open(server)
    expect(() => ws.send('x')).toThrow(expect.objectContaining({ name: 'InvalidStateError', message: 'Sent before connected.' }))
    await watch(ws).opened
    expect(() => (ws.send as () => void).call(ws)).toThrow('WebSocket.send: 1 argument required, but 0 found.')
    expect(() => ws.send(Symbol('x') as unknown as string)).toThrow(TypeError)
  })

  it('sends nothing, and throws nothing, once close() was called or the connection ended', async () => {
    const { ws, peer } = await connected()
    const server = await peer
    ws.close(1000)
    ws.send('while closing')
    expect(ws.bufferedAmount).toBe(0)
    const frames = await server.waitForFrames(1)
    expect(frames.map((frame) => frame.opcode)).toEqual([OPCODE.close])
    server.socket.end(Buffer.alloc(0))
    await sleep(30)
    expect(() => ws.send('after')).not.toThrow()
    expect(server.frames).toHaveLength(1)
  })
})

describe('the closing handshake', () => {
  it('close(code, reason) sends them, leaves the socket closing, and is clean when the server answers in kind', async () => {
    const { ws, peer, seen } = await connected((server) => { server.socket.on('data', () => { if (server.frames.some((frame) => frame.opcode === OPCODE.close)) { server.send(OPCODE.close, closeBody(1000, 'ok')); server.socket.end() } }) })
    const server = await peer
    ws.close(1000, 'bye')
    expect(ws.readyState).toBe(2)
    const close = await seen.closed
    expect(server.frames).toHaveLength(1)
    expect([server.frames[0]?.opcode, server.frames[0]?.payload.readUInt16BE(0), text(server.frames[0]?.payload.subarray(2) ?? new Uint8Array())]).toEqual([OPCODE.close, 1000, 'bye'])
    expect(seen.log.at(-1)).toBe('close@3 1000 true "ok"')
    expect(close).toBeInstanceOf(CloseEvent)
    expect(close).toBeInstanceOf(Event)
    expect(seen.errors).toEqual([])
  })

  it.each<[string, unknown[], string, number | null]>([
    ['no arguments', [], '', null],
    ['a code', [1000], '', 1000],
    ['a code of 3000 and a reason', [3000, 'é'], 'é', 3000],
    ['a reason alone, which makes the code 1000', [undefined, 'r'], 'r', 1000],
    ['a code given as a string', ['1000'], '', 1000],
    ['a fractional code, which is cut', [1000.7], '', 1000],
    ['a null reason, which is the text null', [1000, null], 'null', 1000],
    ['a number as reason', [1000, 5], '5', 1000]
  ])('close() with %s puts the right payload in its frame', async (_name, args, reason, code) => {
    const { ws, peer } = await connected()
    const server = await peer
    ws.close(...(args as [number?, string?]))
    const [frame] = await server.waitForFrames(1)
    expect(frame?.opcode).toBe(OPCODE.close)
    if (code === null) expect(frame?.payload).toHaveLength(0)
    else expect([frame?.payload.readUInt16BE(0), text(frame?.payload.subarray(2) ?? new Uint8Array())]).toEqual([code, reason])
  })

  it.each<[string, unknown[], string, string]>([
    ['code 1', [1], 'InvalidAccessError', 'invalid code'],
    ['code 1005', [1005], 'InvalidAccessError', 'invalid code'],
    ['code 2999', [2999], 'InvalidAccessError', 'invalid code'],
    ['code 5000', [5000], 'InvalidAccessError', 'invalid code'],
    ['code 1001, which only the server may send', [1001], 'InvalidAccessError', 'invalid code'],
    ['a negative code', [-1], 'InvalidAccessError', 'invalid code'],
    ['a code beyond 65535', [70000], 'InvalidAccessError', 'invalid code'],
    ['a code that is not a number', [Number.NaN], 'InvalidAccessError', 'invalid code'],
    ['null as code', [null], 'InvalidAccessError', 'invalid code'],
    ['a reason of 124 bytes', [1000, 'x'.repeat(124)], 'SyntaxError', 'Reason must be less than 123 bytes; received 124'],
    ['a reason of 62 two-byte characters', [1000, 'é'.repeat(62)], 'SyntaxError', 'Reason must be less than 123 bytes; received 124']
  ])('close() with %s throws %s', async (_name, args, name, message) => {
    const { ws } = await connected()
    let thrown: unknown
    try { ws.close(...(args as [number?, string?])) } catch (error) { thrown = error }
    expect(thrown).toBeInstanceOf(DOMException)
    expect(thrown).toMatchObject({ name, message })
    expect(ws.readyState).toBe(1)
  })

  it('accepts a reason of 123 bytes, and a second close() while closing does nothing, even with a code that is refused later', async () => {
    const { ws, peer } = await connected()
    const server = await peer
    ws.close(1000, 'x'.repeat(123))
    ws.close(1000, 'again')
    await server.waitForFrames(1)
    await sleep(30)
    expect(server.frames).toHaveLength(1)
    expect(server.frames[0]?.payload).toHaveLength(125)
    expect(() => ws.close(1)).toThrow(DOMException)
  })

  it('sends the close frame after the data sent before it, a Blob still being read included', async () => {
    const { ws, peer } = await connected()
    const server = await peer
    ws.send(new Blob(['first']))
    ws.send('second')
    ws.close(1000, 'done')
    const frames = await server.waitForFrames(3)
    expect(frames.map((frame) => [frame.opcode, text(frame.payload.subarray(frame.opcode === OPCODE.close ? 2 : 0))])).toEqual([[OPCODE.binary, 'first'], [OPCODE.text, 'second'], [OPCODE.close, 'done']])
  })

  it('answers a close frame of the server with its code and no reason, and is closed, clean, when the server ends the connection', async () => {
    const { peer, seen } = await connected()
    const server = await peer
    server.send(OPCODE.close, closeBody(1001, 'going away'))
    const [echo] = await server.waitForFrames(1)
    expect([echo?.opcode, echo?.payload.readUInt16BE(0), echo?.payload.length]).toEqual([OPCODE.close, 1001, 2])
    await sleep(30)
    expect(seen.log).toEqual(['open@1'])
    server.socket.end()
    await seen.closed
    expect(seen.log.at(-1)).toBe('close@3 1001 true "going away"')
    expect(seen.errors).toEqual([])
  })

  it('answers an empty close frame with an empty one, and reports code 1005', async () => {
    const { peer, seen } = await connected()
    const server = await peer
    server.send(OPCODE.close, '')
    const [echo] = await server.waitForFrames(1)
    expect(echo?.payload).toHaveLength(0)
    server.socket.end()
    await seen.closed
    expect(seen.log.at(-1)).toBe('close@3 1005 true ""')
  })

  it('stays closing, as Node does, while a server that answered the close keeps the connection open', async () => {
    const { ws, peer, seen } = await connected()
    const server = await peer
    ws.close(1000)
    server.send(OPCODE.close, closeBody(1000))
    await sleep(80)
    expect(ws.readyState).toBe(2)
    expect(seen.log).toEqual(['open@1'])
    server.socket.end()
    await seen.closed
    expect(seen.log.at(-1)).toBe('close@3 1000 true ""')
  })

  it('is not clean when the server closes the connection without answering the close frame', async () => {
    const { ws, peer, seen } = await connected()
    const server = await peer
    ws.close(1000)
    await server.waitForFrames(1)
    server.socket.end()
    await seen.closed
    expect(seen.log).toEqual(['open@1', 'error@3', 'close@3 1006 false ""'])
  })
})

/** As `connected`, and hands `taken` the client's own socket stream once the upgrade gives it. */
async function connectedOver (taken: (socket: Duplex) => void): Promise<{ ws: WebSocket, seen: ReturnType<typeof watch> }> {
  const http = createHttpModule({ connect: connectViaRealSocket(), defaultPort: 80 })
  const request = ((...args: Parameters<typeof http.request>) => {
    const made = http.request(...args)
    made.on('upgrade', (_res: unknown, socket: Duplex) => { taken(socket) })
    return made
  }) as typeof http.request
  const server = await serve()
  const ws = new (createWebSocket({ http: request, https: request }))(`ws://127.0.0.1:${server.port}/`)
  sockets.push(ws)
  const seen = watch(ws)
  await seen.opened
  return { ws, seen }
}

describe('a connection that ends without a closing handshake', () => {
  it.each<['end' | 'destroy']>([['end'], ['destroy']])('the server calling %s(): `error`, then `close` 1006', async (how) => {
    const { peer, seen } = await connected()
    const server = await peer
    server.socket[how]()
    await seen.closed
    expect(seen.log).toEqual(['open@1', 'error@3', 'close@3 1006 false ""'])
    expect(seen.errors[0]?.error).toBeInstanceOf(TypeError)
  })

  it('the connection resetting in the middle of a frame', async () => {
    const { peer, seen } = await connected()
    const server = await peer
    server.raw(Buffer.from([0x81, 10, 0x61]))
    await sleep(20)
    server.socket.destroy()
    await seen.closed
    expect(seen.log).toEqual(['open@1', 'error@3', 'close@3 1006 false ""'])
  })

  it('the connection failing with an error on an open socket: `error`, then `close` 1006', async () => {
    let dialed: Duplex | undefined
    const { seen } = await connectedOver((duplex) => { dialed = duplex })
    dialed?.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))
    await seen.closed
    expect(seen.log).toEqual(['open@1', 'error@3', 'close@3 1006 false ""'])
  })

  it('the same after close() was called and before the server answered it', async () => {
    let dialed: Duplex | undefined
    const { ws, seen } = await connectedOver((duplex) => { dialed = duplex })
    ws.close()
    dialed?.destroy(new Error('read ECONNRESET'))
    await seen.closed
    expect(seen.log).toEqual(['open@1', 'error@3', 'close@3 1006 false ""'])
  })
})

describe('a server that breaks the protocol', () => {
  /** The close frame the client answers with: its code, and its reason. */
  const closeOf = (frame: { payload: Buffer } | undefined): [number | undefined, string] => [frame?.payload.readUInt16BE(0), text(frame?.payload.subarray(2) ?? new Uint8Array())]

  it.each<[string, (peer: Peer) => void, number, RegExp]>([
    ['a masked frame', (peer) => peer.send(OPCODE.text, 'hi', { mask: true }), 1002, /masked/],
    ['a reserved bit set', (peer) => peer.send(OPCODE.text, 'hi', { rsv: 4 }), 1002, /RSV1/],
    ['an opcode that does not exist', (peer) => peer.send(3, 'hi'), 1002, /opcode/],
    ['a continuation with nothing to continue', (peer) => peer.send(OPCODE.continuation, 'hi'), 1002, /continuation/],
    ['a new message in the middle of one', (peer) => { peer.send(OPCODE.text, 'a', { fin: false }); peer.send(OPCODE.text, 'b') }, 1002, /continuation/],
    ['a fragmented control frame', (peer) => peer.send(OPCODE.ping, 'a', { fin: false }), 1002, /Control frame/],
    ['a control frame of 126 bytes', (peer) => peer.send(OPCODE.ping, 'a'.repeat(126)), 1002, /Control frame/],
    ['a close frame of one byte', (peer) => peer.send(OPCODE.close, 'x'), 1002, /1-byte/],
    ['a close code of 1005', (peer) => peer.send(OPCODE.close, closeBody(1005)), 1002, /status code/],
    ['a close code of 999', (peer) => peer.send(OPCODE.close, closeBody(999)), 1002, /status code/],
    ['a close code of 1015', (peer) => peer.send(OPCODE.close, closeBody(1015)), 1002, /status code/],
    ['a close reason that is not UTF-8', (peer) => peer.send(OPCODE.close, Buffer.from([0x03, 0xe8, 0xff, 0xfe])), 1007, /UTF-8/],
    ['text that is not UTF-8', (peer) => peer.send(OPCODE.text, Buffer.from([0xff, 0xfe])), 1007, /UTF-8/],
    ['text in parts that is not UTF-8 as a whole', (peer) => { peer.send(OPCODE.text, Buffer.from([0xe2, 0x82]), { fin: false }); peer.send(OPCODE.continuation, Buffer.from([0x20])) }, 1007, /UTF-8/],
    ['a frame announcing more than the client holds', (peer) => peer.raw(Buffer.from([0x82, 127, 0, 0, 0, 1, 0, 0, 0, 0])), 1009, /too large/]
  ])('%s: a close frame with %#d and the reason, the connection ended from the client, `error` and `close` 1006', async (_name, send, code, reason) => {
    const { peer, seen } = await connected()
    const server = await peer
    send(server)
    await seen.closed
    expect(seen.log).toEqual(['open@1', 'error@3', 'close@3 1006 false ""'])
    await server.waitForFrames(1)
    await server.ended
    const [frame] = server.frames
    expect(frame?.opcode).toBe(OPCODE.close)
    expect(closeOf(frame)[0]).toBe(code)
    expect(closeOf(frame)[1]).toMatch(reason)
  })

  it('a message a protocol error follows is delivered, and the ones after the error are not', async () => {
    const { peer, seen } = await connected()
    const server = await peer
    server.raw(Buffer.concat([Buffer.from([0x81, 1, 0x61]), Buffer.from([0x83, 0]), Buffer.from([0x81, 1, 0x62])]))
    await seen.closed
    expect(seen.messages).toEqual(['a'])
  })

  it('a close frame of the client is sent once, whatever else the server sends', async () => {
    const { ws, peer, seen } = await connected()
    const server = await peer
    ws.close(1000)
    server.raw(Buffer.from([0x83, 0]))
    await seen.closed
    await server.ended
    expect(server.frames.filter((frame) => frame.opcode === OPCODE.close)).toHaveLength(1)
  })
})

describe('the on* attributes', () => {
  it('call the handler with the event and the socket as `this`, in the order the listeners and handlers were added', async () => {
    const server = await serve((peer) => { peer.send(OPCODE.text, 'x') })
    const ws = open(server)
    const order: string[] = []
    let self: unknown
    ws.onopen = function (this: WebSocket) { self = this; order.push('onopen') }
    ws.addEventListener('open', () => order.push('listener'))
    ws.onmessage = (event) => order.push(`onmessage:${event.data as string}`)
    await vi.waitFor(() => expect(order).toHaveLength(3))
    expect(order).toEqual(['onopen', 'listener', 'onmessage:x'])
    expect(self).toBe(ws)
  })

  it('read back what was set, take null, and treat a value that is not a function as null', () => {
    const ws = new WS('ws://127.0.0.1:1/')
    sockets.push(ws)
    ws.onerror = () => {}
    const handler = (): void => {}
    ws.onopen = handler
    expect(ws.onopen).toBe(handler)
    ws.onopen = 5 as never
    expect(ws.onopen).toBeNull()
    ws.onclose = handler
    ws.onclose = null
    expect(ws.onclose).toBeNull()
  })

  it('a handler replaced is the only one called, and one set to null is called no more', async () => {
    const server = await serve((peer) => { setTimeout(() => { peer.send(OPCODE.text, 'one'); setTimeout(() => peer.send(OPCODE.text, 'two'), 40) }, 20) })
    const ws = open(server)
    const calls: string[] = []
    ws.onmessage = () => calls.push('first')
    ws.onmessage = (event) => { calls.push(`second:${event.data as string}`); ws.onmessage = null }
    await sleep(120)
    expect(calls).toEqual(['second:one'])
  })

  it('a handler set again takes its place at the end of the listeners, as in Node', async () => {
    const orderOf = async (Class: new (url: string) => WebSocket): Promise<string[]> => {
      const server = await serve()
      const ws = new Class(`ws://127.0.0.1:${server.port}/`)
      sockets.push(ws)
      const order: string[] = []
      ws.onopen = () => order.push('handler-1')
      ws.addEventListener('open', () => order.push('listener'))
      ws.onopen = () => order.push('handler-2')
      await new Promise<void>((resolve) => ws.addEventListener('open', () => setTimeout(resolve, 10)))
      return order
    }
    expect(await orderOf(WS as unknown as new (url: string) => WebSocket)).toEqual(['listener', 'handler-2'])
    expect(await orderOf(globalThis.WebSocket as unknown as new (url: string) => WebSocket)).toEqual(['listener', 'handler-2'])
  })

  it('removeEventListener stops a listener, and the event\'s target is the socket', async () => {
    const server = await serve()
    const ws = open(server)
    const targets: unknown[] = []
    const listener = (event: Event): void => { targets.push(event.target) }
    ws.addEventListener('open', listener)
    ws.addEventListener('open', (event) => targets.push(event.currentTarget))
    ws.removeEventListener('open', listener)
    await watch(ws).opened
    expect(targets).toEqual([ws])
  })
})

describe('matches Node\'s own WebSocket', () => {
  const Node = globalThis.WebSocket

  it.each<[string, unknown[]]>([
    ['no argument', []],
    ['a relative URL', ['/x']],
    ['a fragment', ['http://a/#f']],
    ['the wrong scheme', ['ftp://a']],
    ['a repeated protocol', ['ws://a', ['a', 'a']]],
    ['a protocol that is not a token', ['ws://a', 'bad token']]
  ])('throws the same for %s', (_name, args) => {
    const describeThrown = (Class: new (...a: unknown[]) => WebSocket): string => {
      try {
        const ws = new Class(...args)
        ws.onerror = () => {}
        ws.close()
        return 'did not throw'
      } catch (error) {
        return `${(error as Error).constructor.name} ${(error as Error).name} ${(error as Error).message}`
      }
    }
    expect(describeThrown(WS as unknown as new (...a: unknown[]) => WebSocket)).toBe(describeThrown(Node as unknown as new (...a: unknown[]) => WebSocket))
  })

  it.each([
    'http://127.0.0.1:1/a b?q=1 2', 'https://127.0.0.1:1/', 'WSS://EXAMPLE.com:443/', 'ws://example.com:80/x', 'ws://[::1]:1/', 'ws://u:p@127.0.0.1:1/c'
  ])('reads %s into the same URL', (input) => {
    const urlOf = (Class: new (url: string) => WebSocket): string => { const ws = new Class(input); ws.onerror = () => {}; return ws.url }
    expect(urlOf(WS as unknown as new (url: string) => WebSocket)).toBe(urlOf(Node as unknown as new (url: string) => WebSocket))
  })

  it('sends and answers the same frames on a real connection: a ping, a close, a send of each kind', async () => {
    const run = async (Class: new (url: string) => WebSocket): Promise<unknown[]> => {
      const server = await startWebSocketServer((peer) => { peer.send(OPCODE.ping, 'pp'); peer.send(OPCODE.text, 'hello') })
      const ws = new Class(`ws://127.0.0.1:${server.port}/`)
      const seen: unknown[] = []
      ws.onmessage = (event) => { seen.push(event.data); ws.send('a'); ws.send(new Uint8Array([1, 2])); ws.close(3000, 'done') }
      const peer = server.peers[0] ?? await new Promise<Peer>((resolve) => { const timer = setInterval(() => { const found = server.peers[0]; if (found !== undefined) { clearInterval(timer); resolve(found) } }, 5) })
      const frames = await peer.waitForFrames(4)
      ws.onerror = ws.onclose = null
      const summary = frames.map((frame) => [frame.opcode, frame.masked, Array.from(frame.payload).join(',')])
      peer.socket.destroy()
      await server.close()
      return [seen, summary]
    }
    expect(await run(WS as unknown as new (url: string) => WebSocket)).toEqual(await run(Node as unknown as new (url: string) => WebSocket))
  })
})

describe('where it differs from Node\'s WebSocket, as the support row says', () => {
  /** A server that agrees to permessage-deflate when it is offered, as any server that has it does. */
  const compressing = (headers: Record<string, unknown>): HandshakeAnswer => (headers['sec-websocket-extensions'] === undefined ? {} : { extensions: 'permessage-deflate' })

  it('Node offers permessage-deflate and reports it once agreed; this one offers no extension and reports none', async () => {
    const run = async (Class: new (url: string) => WebSocket): Promise<{ offered: unknown, extensions: string }> => {
      const server = await startWebSocketServer(() => {}, compressing as never)
      const ws = new Class(`ws://127.0.0.1:${server.port}/`)
      await new Promise<void>((resolve) => { ws.onopen = () => resolve(); ws.onerror = () => resolve() })
      const result = { offered: server.requests[0]?.headers['sec-websocket-extensions'], extensions: ws.extensions }
      ws.onerror = ws.onclose = null
      for (const peer of server.peers) peer.socket.destroy()
      await server.close()
      return result
    }
    expect(await run(globalThis.WebSocket as unknown as new (url: string) => WebSocket)).toEqual({ offered: 'permessage-deflate; client_max_window_bits', extensions: 'permessage-deflate' })
    expect(await run(WS as unknown as new (url: string) => WebSocket)).toEqual({ offered: undefined, extensions: '' })
  })

  it('takes a dispatcher option, as Node does, and does nothing with it', () => {
    const ws = new (WS as unknown as new (url: string, options: unknown) => WebSocket)('ws://127.0.0.1:1/', { dispatcher: { dispatch: () => {} } })
    sockets.push(ws)
    ws.onerror = () => {}
    expect(ws.url).toBe('ws://127.0.0.1:1/')
  })
})

describe('the WebSocket of the http module, over a stubbed orivon.net', () => {
  afterEach(() => {
    vi.useRealTimers()
    delete (globalThis as { orivon?: unknown }).orivon
    vi.resetModules()
  })

  /** `orivon.net` whose connect and connectSecure both reach a real loopback server, and which says which one was asked. */
  function stubNet (): { plain: unknown[], secure: unknown[] } {
    const plain: unknown[] = []
    const secure: unknown[] = []
    const dial = connectViaRealSocket()
    ;(globalThis as { orivon?: unknown }).orivon = {
      net: {
        connect: async (options: { host: string, port: number }) => { plain.push(options); return await dial(options as never) },
        connectSecure: async (options: { host: string, port: number }) => {
          secure.push(options)
          return Object.assign(await dial(options as never), { authorized: true, alpnProtocol: false, peerCertificate: null })
        }
      }
    }
    return { plain, secure }
  }

  it.each([['ws', 'plain'], ['wss', 'secure']] as const)('a %s: address is opened with orivon.net\'s %s call, and messages go both ways', async (scheme, which) => {
    const calls = stubNet()
    const server = await serve((peer) => { peer.send(OPCODE.text, 'welcome') })
    const http = await import('../http.js')
    const ws = new http.WebSocket(`${scheme}://127.0.0.1:${server.port}/via-module`)
    sockets.push(ws)
    const seen = watch(ws)
    await seen.opened
    await vi.waitFor(() => expect(seen.messages).toEqual(['welcome']))
    ws.send('hi')
    const frames = await (server.peers[0] as Peer).waitForFrames(1)
    expect(text(frames[0]?.payload ?? new Uint8Array())).toBe('hi')
    expect(server.requests[0]?.url).toBe('/via-module')
    expect(calls[which]).toMatchObject([{ host: '127.0.0.1', port: server.port }])
    expect(calls[which === 'plain' ? 'secure' : 'plain']).toEqual([])
  })

  it('a wss: handshake that is not answered in 300 s fails too, counted from the secure socket\'s connect', async () => {
    const dial = silentDial()
    ;(globalThis as { orivon?: unknown }).orivon = {
      net: {
        connect: async () => { throw new Error('the plain call was not asked for') },
        connectSecure: async (options: { host: string, port: number }) => Object.assign(await dial(options as never), { authorized: true, alpnProtocol: false, peerCertificate: null })
      }
    }
    const http = await import('../http.js')
    vi.useFakeTimers()
    const ws = new http.WebSocket('wss://127.0.0.1:1/')
    sockets.push(ws)
    const seen = watch(ws)
    await vi.advanceTimersByTimeAsync(299_999)
    expect([ws.readyState, seen.log]).toEqual([0, []])
    await vi.advanceTimersByTimeAsync(1)
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
  })

  it('a site with no net grant gets `error` and `close`, with the broker\'s refusal as the cause', async () => {
    const denied = Object.assign(new Error('tcp.connect is not granted'), { name: 'OrivonError', code: 'denied' })
    ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: async () => { throw denied }, connectSecure: async () => { throw denied } } }
    const http = await import('../http.js')
    const ws = new http.WebSocket('ws://127.0.0.1:9/')
    sockets.push(ws)
    const seen = watch(ws)
    await seen.closed
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
    expect((seen.errors[0]?.error as { cause?: { orivonCode?: string } }).cause?.orivonCode).toBe('denied')
  })
})

describe('a refused handshake whose answer has a body that never ends', () => {
  it('ends the connection with `error` and `close` and leaves no uncaught error behind', async () => {
    const uncaught: unknown[] = []
    const onUncaught = (error: unknown): void => { uncaught.push(error) }
    process.on('uncaughtException', onUncaught)
    try {
      const server = await serve(() => {}, { status: '403 Forbidden', after: Buffer.from('no entry, and a body that never completes') })
      const ws = open(server)
      const seen = watch(ws)
      await seen.closed
      await sleep(60)
      expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
      expect(uncaught).toEqual([])
    } finally {
      process.off('uncaughtException', onUncaught)
    }
  })
})

describe('the opening handshake\'s timeout', () => {
  afterEach(() => { vi.useRealTimers() })

  it('fails a handshake that is not answered in 300 s, as Node\'s does: `error`, then `close` 1006', async () => {
    vi.useFakeTimers()
    const ws = new (classOver(silentDial()))('ws://127.0.0.1:1/')
    sockets.push(ws)
    const seen = watch(ws)
    await vi.advanceTimersByTimeAsync(299_999)
    expect([ws.readyState, seen.log]).toEqual([0, []])
    await vi.advanceTimersByTimeAsync(1)
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
    expect((seen.errors[0]?.error as Error).message).toMatch(/not answered in 300 s/)
  })

  it('counts from the socket\'s connect, not from the constructor', async () => {
    vi.useFakeTimers()
    const ws = new (classOver(silentDial(100_000)))('ws://127.0.0.1:1/')
    sockets.push(ws)
    const seen = watch(ws)
    await vi.advanceTimersByTimeAsync(399_999)
    expect([ws.readyState, seen.log]).toEqual([0, []])
    await vi.advanceTimersByTimeAsync(1)
    expect(seen.log).toEqual(['error@3', 'close@3 1006 false ""'])
  })

  it('stops its timer when the 101 arrives: an open connection is still open at 300 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const server = await serve()
    const ws = open(server)
    const seen = watch(ws)
    await seen.opened
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(600_000)
    expect([ws.readyState, seen.log]).toEqual([1, ['open@1']])
  })

  it('stops its timer when the connection ends, and when close() is called while it waits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const refused = await serve(() => {}, { status: '403 Forbidden' })
    await watch(open(refused)).closed
    expect(vi.getTimerCount()).toBe(0)

    const ws = new (classOver(silentDial()))('ws://127.0.0.1:1/')
    sockets.push(ws)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    const seen = watch(ws)
    ws.close()
    await seen.closed
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a message larger than the page will hold', () => {
  it('a message in parts that adds up past 128 MiB fails the connection with 1009, though no part is that large', async () => {
    const { peer, seen } = await connected()
    const server = await peer
    const part = Buffer.alloc(65 * 1024 * 1024, 0x61)
    server.send(OPCODE.text, part, { fin: false })
    server.send(OPCODE.continuation, part)
    await seen.closed
    expect(seen.log).toEqual(['open@1', 'error@3', 'close@3 1006 false ""'])
    expect(seen.messages).toEqual([])
    expect((seen.errors[0]?.error as Error).message).toBe('Received payload is too large.')
    const [frame] = await server.waitForFrames(1)
    expect([frame?.opcode, frame?.payload.readUInt16BE(0)]).toEqual([OPCODE.close, 1009])
  })

  it('a message that fails while it is delivered fails the connection with a close frame, and nothing escapes the socket\'s listener', async () => {
    const uncaught: unknown[] = []
    const record = (error: unknown): void => { uncaught.push(error) }
    process.on('uncaughtException', record)
    process.on('unhandledRejection', record)
    vi.stubGlobal('Blob', class { constructor () { throw new RangeError('Array buffer allocation failed') } })
    try {
      const { peer, seen } = await connected()
      const server = await peer
      server.send(OPCODE.binary, 'xyz')
      await vi.waitFor(() => { expect(seen.log).toEqual(['open@1', 'error@3', 'close@3 1006 false ""']) }, { timeout: 3000 })
      const [frame] = await server.waitForFrames(1)
      expect([frame?.opcode, frame?.payload.readUInt16BE(0)]).toEqual([OPCODE.close, 1009])
      expect(((seen.errors[0]?.error as Error).cause as Error).message).toBe('Array buffer allocation failed')
      await sleep(40)
      expect(uncaught).toEqual([])
    } finally {
      vi.unstubAllGlobals()
      process.off('uncaughtException', record)
      process.off('unhandledRejection', record)
    }
  })
})

describe('a failed WebSocket whose server takes nothing more', () => {
  it('closes its socket all the same', async () => {
    let stalled = false
    let released = false
    const real = connectViaRealSocket()
    const dial: NetDialFn = async (options) => {
      const handle = await real(options)
      const writer = handle.writable.getWriter()
      return {
        ...handle,
        closed: handle.closed,
        readable: handle.readable,
        writable: new WritableStream<Uint8Array>({ write: async (chunk) => { if (stalled) await new Promise(() => {}); await writer.write(chunk) } }),
        close: async () => { released = true; await handle.close() },
        setNoDelay: async (on) => { await handle.setNoDelay(on) },
        setKeepAlive: async (on, delay) => { await handle.setKeepAlive(on, delay) }
      }
    }
    let resolvePeer!: (peer: Peer) => void
    const peer = new Promise<Peer>((resolve) => { resolvePeer = resolve })
    const server = await serve((connection) => { resolvePeer(connection) })
    const ws = new (classOver(dial))(`ws://127.0.0.1:${server.port}/`)
    sockets.push(ws)
    const seen = watch(ws)
    await seen.opened
    stalled = true
    ;(await peer).send(3, 'x')
    expect((await seen.closed).code).toBe(1006)
    await vi.waitFor(() => { expect(released).toBe(true) }, { timeout: 5000 })
  }, 10_000)
})
