// Faults of the engine and its routes, each on the shim over loopback, beside Node where Node has an answer.

import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nodeTls from 'node:tls'
import type * as nodeNet from 'node:net'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import * as certs from './fixtures/certs.js'

type Tls = typeof nodeTls

let shim: Tls
let secureDials = 0
const closers: Array<() => void> = []
const PAIR = { key: certs.SERVER_KEY, cert: certs.SERVER_CERT }
const pause = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

beforeEach(async () => {
  vi.resetModules()
  secureDials = 0
  ;(globalThis as { orivon?: unknown }).orivon = {
    net: {
      connect: connectViaRealSocket(),
      listen: listenViaRealSocket(),
      connectSecure: async () => { secureDials++; throw new Error('the browser\'s TLS was asked') }
    }
  } as unknown as Orivon
  shim = await import('../../net/tls.js') as unknown as Tls
})

afterEach(() => {
  for (const close of closers.splice(0)) close()
  delete (globalThis as { orivon?: unknown }).orivon
  vi.unstubAllGlobals()
})

async function listen (server: nodeTls.Server): Promise<number> {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  closers.push(() => { server.close() })
  return (server.address() as nodeNet.AddressInfo).port
}

function client (port: number, options: nodeTls.ConnectionOptions = {}): nodeTls.TLSSocket {
  const socket = nodeTls.connect({ port, host: '127.0.0.1', servername: 'localhost', ca: certs.CA, ...options })
  socket.on('error', () => {})
  closers.push(() => { socket.destroy() })
  return socket
}

describe('a context an SNICallback answered', () => {
  it('lives as long as the connection that took it', async () => {
    const watched: Array<WeakRef<object>> = []
    // Records what the engine frees a context for, without ever running the free.
    vi.stubGlobal('FinalizationRegistry', class { register (target: object): void { watched.push(new WeakRef(target)) } })
    vi.resetModules()
    shim = await import('../../net/tls.js') as unknown as Tls
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    let held: unknown
    const server = shim.createServer({ ...PAIR, SNICallback: (_name, done) => { done(null, shim.createSecureContext({ ...PAIR })) } }, (socket) => { held = socket })
    const port = await listen(server)
    await new Promise<void>((resolve) => { client(port).on('secureConnect', () => { resolve() }) })
    await pause(50)
    for (let turn = 0; turn < 5; turn++) { gc(); await pause(10) }
    expect(held).toBeDefined()
    expect(watched.length).toBeGreaterThan(1)
    expect(watched.filter((ref) => ref.deref() === undefined)).toEqual([])
  })
})

describe('destroy() when the peer stopped reading', () => {
  it.each([['destroy()', undefined], ['destroy(error)', new Error('gone')]])('%s closes the connection, and close() ends', async (_name, error) => {
    let accepted: nodeTls.TLSSocket | undefined
    const server = shim.createServer(PAIR, (socket) => {
      accepted = socket
      socket.on('error', () => {})
      socket.write(Buffer.alloc(32 * 1024 * 1024))
    })
    const port = await listen(server)
    const reader = client(port)
    reader.on('secureConnect', () => { reader.pause() })
    await pause(500)
    accepted!.destroy(error)
    const closed = new Promise<string>((resolve) => { server.close(() => { resolve('closed') }) })
    expect(await Promise.race([closed, pause(3000).then(() => 'open')])).toBe('closed')
  })
})

describe('session and keylog listeners added right after tls.connect()', () => {
  it('are heard, on the shim\'s own TLS', async () => {
    const server = nodeTls.createServer(PAIR, (socket) => { socket.end('x') })
    const port = await listen(server)
    const socket = shim.connect({ port, host: '127.0.0.1', servername: 'localhost', ca: certs.CA })
    let sessions = 0
    let lines = 0
    socket.on('session', () => { sessions++ })
    socket.on('keylog', () => { lines++ })
    socket.on('data', () => {})
    await new Promise<void>((resolve) => { socket.on('close', () => { resolve() }) })
    expect([sessions > 0, lines > 0, secureDials]).toEqual([true, true, 0])
  })

  it('but a listener of the shim\'s own leaves the connection on the browser\'s route', async () => {
    const { kOwnListener } = await import('../../net/tls-marks.js')
    const socket = shim.connect({ port: 443, host: 'example.test' })
    socket.on('session', Object.assign(() => {}, { [kOwnListener]: true }))
    socket.on('error', () => {})
    closers.push(() => { socket.destroy() })
    await pause(50)
    expect(secureDials).toBe(1)
  })
})

describe('a session listener added in the connect callback', () => {
  it('is heard on the shim\'s own TLS; the browser\'s handshake reports no session', async () => {
    const server = nodeTls.createServer(PAIR, (socket) => { socket.write('x'); setTimeout(() => { socket.end() }, 100) })
    const port = await listen(server)
    let sessions = 0
    await new Promise<void>((resolve) => {
      const socket = shim.connect({ port, host: '127.0.0.1', servername: 'localhost', ca: certs.CA, minVersion: 'TLSv1.3' }, () => { socket.on('session', () => { sessions++ }) })
      socket.on('data', () => {})
      socket.on('close', () => { resolve() })
    })
    expect(sessions).toBeGreaterThan(0)
  })
})

describe('a peer that closes right after its close_notify', () => {
  it('is an end and a close, not an error, when this side\'s close_notify has nowhere to go', async () => {
    let gone = false
    const real = connectViaRealSocket()
    ;(globalThis as { orivon?: any }).orivon.net.connect = async (options: Parameters<typeof real>[0]) => {
      const handle = await real(options)
      const writer = handle.writable.getWriter()
      const fail = (): void => { if (gone) throw new Error('socket failed: closed') }
      const writable = new WritableStream<Uint8Array>({
        write: async (chunk) => { fail(); await writer.write(chunk) },
        close: async () => { fail(); await writer.close() }
      })
      return { readable: handle.readable, writable, closed: handle.closed, close: handle.close.bind(handle), setNoDelay: handle.setNoDelay, setKeepAlive: handle.setKeepAlive, remoteAddress: handle.remoteAddress, remotePort: handle.remotePort }
    }
    const server = shim.createServer({ ...PAIR, sessionTimeout: 300 }, (socket) => { socket.end('reply') })
    const port = await listen(server)
    const seen: string[] = []
    await new Promise<void>((resolve) => {
      const socket = shim.connect({ port, host: '127.0.0.1', servername: 'localhost', ca: certs.CA, minVersion: 'TLSv1.3' })
      socket.on('data', (chunk) => { gone = true; seen.push(String(chunk)) })
      socket.on('end', () => { seen.push('end') })
      socket.on('error', (error) => { seen.push(error.message) })
      socket.on('close', () => { resolve() })
    })
    expect(seen).toEqual(['reply', 'end'])
  })
})

describe('checkServerIdentity', () => {
  it.each([['a string', 'bad'], ['true', true], ['an object', { code: 'NOPE' }], ['false', false]])('that answers %s refuses or passes as Node\'s does', async (_name, answer) => {
    const run = async (tls: Tls): Promise<unknown> => {
      const server = nodeTls.createServer(PAIR, (socket) => { socket.on('error', () => {}); socket.end() })
      const port = await listen(server)
      return await new Promise((resolve) => {
        const socket = tls.connect({ port, host: '127.0.0.1', servername: 'localhost', ca: certs.CA, minDHSize: 1024, checkServerIdentity: () => answer as never })
        socket.on('secureConnect', () => { resolve(['connected', socket.authorized]) })
        socket.on('error', (error: unknown) => { resolve(['refused', error]) })
        closers.push(() => { socket.destroy() })
      })
    }
    expect(await run(shim)).toEqual(await run(nodeTls))
  })
})

describe('a server that requires a client certificate', () => {
  it.each([['none', {}], ['one of another authority', { key: certs.SELF_KEY, cert: certs.SELF_CERT }]])('and gets %s says so in tlsClientError, as Node\'s does', async (_name, sent) => {
    const run = async (tls: Tls): Promise<unknown> => {
      const server = tls.createServer({ ...PAIR, ca: certs.CA, requestCert: true, rejectUnauthorized: true }, () => {})
      const told = new Promise((resolve) => { server.on('tlsClientError', (error: NodeJS.ErrnoException) => { resolve(error.code) }) })
      client(await listen(server), sent)
      return await Promise.race([told, pause(3000).then(() => 'nothing')])
    }
    expect(await run(shim)).toEqual(await run(nodeTls))
  })
})
