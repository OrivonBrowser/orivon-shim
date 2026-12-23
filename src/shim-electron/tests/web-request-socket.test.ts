// A page's `new WebSocket` under `session.webRequest`. The page's own WebSocket is Node's, to a server of this
// computer; the shim's, which carries a socket once a listener reads or changes headers, dials what the site is granted.

import { createHash } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWebSocket } from '../../shim/http/websocket.js'
import type { ElectronModule } from '../runtime.js'
import type { RealmGlobal } from '../seams.js'
import { grantedHttp } from './support/granted-http.js'
import { realPage } from './support/real-page.js'

const SITE = 'http://site.test'

interface Echo {
  readonly url: string
  readonly port: number
  /** The headers of each handshake the server read. */
  readonly seen: IncomingHttpHeaders[]
  close: () => Promise<void>
}

/** A server that answers a handshake (403 for `/no`) and sends each text frame back. */
async function echoServer (): Promise<Echo> {
  const seen: IncomingHttpHeaders[] = []
  const open = new Set<Duplex>()
  const server: Server = createServer()
  server.on('upgrade', (request, socket) => {
    seen.push(request.headers)
    open.add(socket)
    socket.on('error', () => {})
    if (request.url === '/no') { socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'); return }
    const accept = createHash('sha1').update(`${String(request.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    const protocol = request.headers['sec-websocket-protocol']?.split(',')[0]
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n` +
      `${protocol === undefined ? '' : `Sec-WebSocket-Protocol: ${protocol}\r\n`}Set-Cookie: kept=yes\r\n\r\n`)
    socket.on('data', (frame: Buffer) => {
      const opcode = frame[0]! & 0x0f
      const length = frame[1]! & 0x7f
      const mask = frame.subarray(2, 6)
      const payload = frame.subarray(6, 6 + length).map((byte, at) => byte ^ mask[at % 4]!)
      socket.write(Buffer.concat([Buffer.from([0x80 | opcode, length]), payload]))
      if (opcode === 8) socket.end()
    })
  })
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
  const { port } = server.address() as AddressInfo
  return {
    url: `ws://127.0.0.1:${String(port)}`,
    port,
    seen,
    close: async () => { await new Promise<void>((done) => { for (const each of open) each.destroy(); server.close(() => { done() }) }) }
  }
}

const servers: Echo[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(async (each) => { await each.close() })) })

async function server (): Promise<Echo> {
  const made = await echoServer()
  servers.push(made)
  return made
}

type Page = RealmGlobal & { WebSocket: typeof WebSocket }

interface Made {
  readonly electron: ElectronModule
  readonly realm: Page
  readonly Native: typeof WebSocket
  readonly dials: string[]
  readonly reported: unknown[]
}

/** A built app's page at `SITE` whose browser `WebSocket` is Node's, with the shim's `http` allowed to dial `granted`. */
function page (granted: readonly Echo[] = []): Made {
  const Native = class WebSocket extends globalThis.WebSocket {}
  const { electron, global, reported } = realPage({ WebSocket: Native, location: new URL(`${SITE}/index.html`) as unknown as Location } as Partial<RealmGlobal>)
  const { layer, dials } = grantedHttp(granted.map((each) => `127.0.0.1:${String(each.port)}`))
  const http = { ...layer.http, WebSocket: createWebSocket({ http: layer.http.request as never, https: layer.https.request as never }) }
  Object.assign(global, { __orivonElectron: { runtime: { require: (specifier: string) => ({ http, https: layer.https, buffer: { Buffer } } as Record<string, unknown>)[specifier] } } })
  return { electron, realm: global as Page, Native, dials, reported }
}

type Details = Record<string, any>
type Answer = Record<string, unknown>

/** Sets a listener for every event, which notes its name and details; `answers` says what one with a callback gives it. */
function listen (electron: ElectronModule, events: readonly string[], answers: Record<string, (details: Details) => Answer> = {}): Array<[string, Details]> {
  const heard: Array<[string, Details]> = []
  const webRequest = electron.session.defaultSession.webRequest as unknown as Record<string, (listener: unknown) => void>
  for (const event of events) {
    webRequest[event]!((details: Details, callback?: (answer: Answer) => void) => {
      heard.push([event, details])
      callback?.(answers[event]?.(details) ?? {})
    })
  }
  return heard
}

const EVERY = ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onResponseStarted', 'onCompleted', 'onErrorOccurred']
const OBSERVING = ['onBeforeRequest', 'onResponseStarted', 'onCompleted', 'onErrorOccurred']

/** The events of `socket`, resolved once it closes. A message is answered by closing the socket. */
async function talk (socket: WebSocket, say?: string): Promise<string[]> {
  const told: string[] = []
  return await new Promise((resolve) => {
    socket.onopen = () => { told.push(`open ${String(socket.readyState)}`); if (say !== undefined) socket.send(say); else socket.close() }
    socket.onmessage = (event) => { told.push(`message ${String(event.data)}`); socket.close(1000, 'done') }
    socket.onerror = () => { told.push('error') }
    socket.onclose = (event) => { told.push(`close ${String(event.code)} ${String(event.wasClean)} ${String(socket.readyState)}`); resolve(told) }
  })
}

describe('a WebSocket under session.webRequest', () => {
  it('leaves the page\'s WebSocket as it is while no listener could take one', () => {
    const { electron, realm, Native } = page()
    expect(realm.WebSocket).toBe(Native)
    const { webRequest } = electron.session.defaultSession
    webRequest.onBeforeRequest({ urls: ['https://*/*', '*://*/*'] }, (_: unknown, callback: (answer: object) => void) => { callback({}) })
    webRequest.onCompleted({ urls: ['<all_urls>'], types: ['xhr'] }, () => {})
    expect(realm.WebSocket).toBe(Native)
    webRequest.onSendHeaders({ urls: ['wss://*/*'] }, () => {})
    expect(realm.WebSocket).not.toBe(Native)
  })

  it('leaves a socket no filter takes to the browser, unheard', async () => {
    const echo = await server()
    const { electron, realm, Native } = page()
    const heard: unknown[] = []
    electron.session.defaultSession.webRequest.onBeforeRequest({ urls: ['ws://other.test/*'] }, (details: unknown) => { heard.push(details) })
    const socket = new realm.WebSocket(`${echo.url}/a`)
    expect(Object.getPrototypeOf(socket)).toBe(Native.prototype)
    expect(await talk(socket, 'hi')).toContain('message hi')
    expect(heard).toEqual([])
  })

  it('asks onBeforeRequest before the browser\'s own socket, which needs no permission of the shim\'s', async () => {
    const echo = await server()
    const { electron, realm, dials } = page()
    const heard = listen(electron, OBSERVING)
    const socket = new realm.WebSocket(`${echo.url}/a`, ['chat', 'other'])
    expect(socket).toBeInstanceOf(realm.WebSocket)
    expect([socket.readyState, socket.CONNECTING, socket.url, socket.protocol, socket.bufferedAmount, socket.extensions, socket.binaryType])
      .toEqual([0, 0, `${echo.url}/a`, '', 0, '', 'blob'])
    expect(() => { socket.send('early') }).toThrow(expect.objectContaining({ name: 'InvalidStateError' }))
    expect(socket.send.name).toBe('send')
    expect(await talk(socket, 'hi')).toEqual(['open 1', 'message hi', 'close 1000 true 3'])
    expect(socket.protocol).toBe('chat')
    expect(heard.map(([event]) => event)).toEqual(['onBeforeRequest', 'onResponseStarted', 'onCompleted'])
    expect(heard[0]![1]).toMatchObject({ url: `${echo.url}/a`, method: 'GET', resourceType: 'webSocket', initiatorOrigin: SITE })
    expect(heard[2]![1]).toMatchObject({ statusCode: 101, statusLine: 'HTTP/1.1 101 Switching Protocols', error: 'net::ERR_WS_UPGRADE' })
    expect(dials).toEqual([])
  })

  it('fails a cancelled socket as the browser fails one, before anything is sent', async () => {
    const echo = await server()
    const { electron, realm, dials } = page([echo])
    const heard = listen(electron, EVERY, { onBeforeRequest: () => ({ cancel: true }) })
    const socket = new realm.WebSocket(echo.url)
    expect(await talk(socket)).toEqual(['error', 'close 1006 false 3'])
    expect(heard.map(([event, details]) => [event, details.error])).toEqual([['onBeforeRequest', undefined], ['onErrorOccurred', 'net::ERR_BLOCKED_BY_CLIENT']])
    expect([echo.seen.length, dials.length]).toEqual([0, 0])
    socket.send('late')
    expect(socket.bufferedAmount).toBe(4)
  })

  it('ignores a redirectURL, as Electron does for a WebSocket', async () => {
    const echo = await server()
    const { electron, realm } = page()
    listen(electron, ['onBeforeRequest'], { onBeforeRequest: () => ({ redirectURL: 'ws://elsewhere.test/' }) })
    expect(await talk(new realm.WebSocket(`${echo.url}/a`), 'hi')).toContain('message hi')
    expect(echo.seen.length).toBe(1)
  })

  it('sends what onBeforeSendHeaders leaves over the shim\'s client, and tells every event in Electron\'s order', async () => {
    const echo = await server()
    const { electron, realm, dials } = page([echo])
    await electron.session.defaultSession.cookies.set({ url: `http://127.0.0.1:${String(echo.port)}`, name: 'mine', value: '1' })
    const heard = listen(electron, EVERY, {
      onBeforeSendHeaders: ({ requestHeaders }) => {
        const { 'Accept-Encoding': _, ...rest } = requestHeaders as Record<string, string>
        return { requestHeaders: { ...rest, 'User-Agent': 'Mine', 'X-Added': 'yes' } }
      }
    })
    const socket = new realm.WebSocket(`${echo.url}/a`, 'chat')
    expect(await talk(socket, 'hi')).toEqual(['open 1', 'message hi', 'close 1000 true 3'])
    expect(socket.protocol).toBe('chat')
    expect(dials).toEqual([`127.0.0.1:${String(echo.port)}`])
    expect(echo.seen[0]).toMatchObject({ 'user-agent': 'Mine', 'x-added': 'yes', origin: SITE, cookie: 'mine=1', 'sec-websocket-protocol': 'chat' })
    expect(echo.seen[0]!['accept-encoding']).toBeUndefined()
    expect(echo.seen[0]!.accept).toBeUndefined()
    expect(heard.map(([event]) => event)).toEqual(['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onResponseStarted', 'onCompleted'])
    expect(heard[1]![1].requestHeaders).toMatchObject({ Origin: SITE, 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Protocol': 'chat', Cookie: 'mine=1' })
    expect(heard[3]![1]).toMatchObject({ statusCode: 101, responseHeaders: { upgrade: ['websocket'], 'set-cookie': ['kept=yes'] } })
    expect(heard[5]![1].error).toBe('net::ERR_WS_UPGRADE')
    const kept = await electron.session.defaultSession.cookies.get({ name: 'kept' })
    expect(kept.map((cookie: { value: string }) => cookie.value)).toEqual(['yes'])
  })

  it.each([
    ['onBeforeSendHeaders', 0],
    ['onHeadersReceived', 1]
  ])('fails a socket %s cancels', async (event, handshakes) => {
    const echo = await server()
    const { electron, realm } = page([echo])
    const heard = listen(electron, EVERY, { [event]: () => ({ cancel: true }) })
    expect(await talk(new realm.WebSocket(echo.url))).toEqual(['error', 'close 1006 false 3'])
    expect(heard.at(-1)![1].error).toBe('net::ERR_BLOCKED_BY_CLIENT')
    expect(echo.seen.length).toBe(handshakes)
  })

  it('checks the handshake against the headers onHeadersReceived leaves', async () => {
    const echo = await server()
    const { electron, realm } = page([echo])
    const heard = listen(electron, EVERY, { onHeadersReceived: ({ responseHeaders }) => ({ responseHeaders: { ...responseHeaders as object, 'sec-websocket-accept': 'wrong' } }) })
    expect(await talk(new realm.WebSocket(echo.url))).toEqual(['error', 'close 1006 false 3'])
    expect(heard.at(-1)![1].error).toBe('net::ERR_FAILED')
  })

  it('tells the answer of a server that refuses the handshake, then the failure', async () => {
    const echo = await server()
    const { electron, realm } = page([echo])
    const heard = listen(electron, EVERY)
    expect(await talk(new realm.WebSocket(`${echo.url}/no`))).toEqual(['error', 'close 1006 false 3'])
    expect(heard.map(([event]) => event)).toEqual(['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onErrorOccurred'])
    expect(heard[3]![1].statusCode).toBe(403)
  })

  it('leaves a host the site has no permission for to the browser, with one warning, and asks no header listener', async () => {
    const echo = await server()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { electron, realm, dials } = page()
    const heard = listen(electron, EVERY, { onBeforeSendHeaders: () => ({ requestHeaders: { 'User-Agent': 'Mine' } }) })
    expect(await talk(new realm.WebSocket(echo.url), 'hi')).toEqual(['open 1', 'message hi', 'close 1000 true 3'])
    expect(await talk(new realm.WebSocket(echo.url), 'hi')).toContain('message hi')
    expect(heard.map(([event]) => event)).toEqual(['onBeforeRequest', 'onResponseStarted', 'onCompleted', 'onBeforeRequest', 'onResponseStarted', 'onCompleted'])
    expect([echo.seen.length, echo.seen[0]!['user-agent'] === 'Mine', dials.length]).toEqual([2, false, 2])
    const warnings = warn.mock.calls.map((call) => call.join(' ')).filter((line) => line.includes('WebSocket'))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(`"127.0.0.1:${String(echo.port)}" entry in net.tcp.connect`)
    warn.mockRestore()
  })

  it('cancels at onBeforeRequest a socket of a host the site has no permission for', async () => {
    const echo = await server()
    const { electron, realm, dials } = page()
    const heard = listen(electron, EVERY, { onBeforeRequest: () => ({ cancel: true }) })
    expect(await talk(new realm.WebSocket(echo.url))).toEqual(['error', 'close 1006 false 3'])
    expect(heard.map(([event]) => event)).toEqual(['onBeforeRequest', 'onErrorOccurred'])
    expect([echo.seen.length, dials.length]).toEqual([0, 0])
  })

  it('fails, and does not turn to the browser, where the server refuses the connection', async () => {
    const echo = await server()
    const { electron, realm } = page([echo])
    await echo.close()
    servers.splice(servers.indexOf(echo), 1)
    const heard = listen(electron, EVERY)
    expect(await talk(new realm.WebSocket(echo.url))).toEqual(['error', 'close 1006 false 3'])
    expect(heard.map(([event]) => event)).toEqual(['onBeforeRequest', 'onErrorOccurred'])
  })

  it('closes a socket that is still waiting for a listener, and never opens it', async () => {
    const echo = await server()
    const { electron, realm } = page()
    const heard: string[] = []
    let answer: ((response: object) => void) | undefined
    electron.session.defaultSession.webRequest.onBeforeRequest((_: unknown, callback: (response: object) => void) => { answer = callback })
    electron.session.defaultSession.webRequest.onErrorOccurred(({ error }: { error: string }) => { heard.push(error) })
    const socket = new realm.WebSocket(echo.url)
    const told = talk(socket)
    socket.close()
    expect(socket.readyState).toBe(2)
    expect(await told).toEqual(['error', 'close 1006 false 3'])
    answer?.({})
    expect(heard).toEqual(['net::ERR_FAILED'])
    expect(echo.seen.length).toBe(0)
  })

  it('takes a subclass, a handler replaced in place and the browser\'s argument errors', async () => {
    const echo = await server()
    const { electron, realm } = page()
    listen(electron, ['onBeforeRequest'])
    class Mine extends realm.WebSocket { greet (): string { return `to ${this.url}` } }
    const socket = new Mine(echo.url)
    expect([socket instanceof Mine, socket instanceof realm.WebSocket, socket.greet()]).toEqual([true, true, `to ${echo.url}/`])
    socket.binaryType = 'arraybuffer'
    const order: string[] = []
    socket.onopen = () => { order.push('replaced') }
    socket.addEventListener('open', () => { order.push('listener') })
    socket.onopen = () => { order.push('handler') }
    await new Promise<void>((resolve) => { socket.addEventListener('open', () => { resolve() }) })
    expect(order).toEqual(['handler', 'listener'])
    expect(() => { socket.close(999) }).toThrow(expect.objectContaining({ name: 'InvalidAccessError' }))
    expect(() => new realm.WebSocket('ws://a.test/#x')).toThrow(expect.objectContaining({ name: 'SyntaxError' }))
    expect(() => new realm.WebSocket(echo.url, ['a', 'a'])).toThrow(expect.objectContaining({ name: 'SyntaxError' }))
    await new Promise<void>((resolve) => { socket.onclose = () => { resolve() }; socket.close() })
  })

  it.each([
    ['the emulation wraps first', true],
    ['the listeners wrap first', false]
  ])('fails a socket of an offline session, when %s', async (_, emulationFirst) => {
    const echo = await server()
    const { electron, realm, dials } = page([echo])
    const offline = (): void => { electron.session.defaultSession.enableNetworkEmulation({ offline: true }) }
    if (emulationFirst) offline()
    const heard = listen(electron, EVERY)
    if (!emulationFirst) offline()
    expect(await talk(new realm.WebSocket(echo.url))).toEqual(['error', 'close 1006 false 3'])
    expect(heard.map(([event, details]) => [event, details.url, details.error])).toEqual([
      ['onBeforeRequest', `${echo.url}/`, undefined], ['onErrorOccurred', `${echo.url}/`, 'net::ERR_INTERNET_DISCONNECTED']])
    expect([echo.seen.length, dials.length]).toEqual([0, 0])
    electron.session.defaultSession.disableNetworkEmulation()
    expect(await talk(new realm.WebSocket(echo.url), 'hi')).toContain('message hi')
  })

  it('is closed by session.closeAllConnections when the shim carries it', async () => {
    const echo = await server()
    const { electron, realm } = page([echo])
    listen(electron, EVERY)
    const socket = new realm.WebSocket(echo.url)
    await new Promise<void>((resolve) => { socket.onopen = () => { resolve() } })
    const closed = new Promise<number>((resolve) => { socket.onclose = (event) => { resolve(event.code) } })
    await electron.session.defaultSession.closeAllConnections()
    expect(await closed).toBeGreaterThan(0)
  })
})
