// What a program sees of `tls` and `https` outside a handshake's options, each case run by Node's own modules and by
// the shim's: NODE_TLS_REJECT_UNAUTHORIZED, a server side upgraded by hand, the members of an upgraded socket, and
// what a secure server refuses as its first argument.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as nodeTls from 'node:tls'
import * as nodeHttps from 'node:https'
import * as nodeNet from 'node:net'
import { Duplex, PassThrough } from 'node:stream'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'
import * as certs from '../../tls-engine/tests/fixtures/certs.js'

const PAIR = { cert: certs.SERVER_CERT, key: certs.SERVER_KEY }
const closers: Array<() => void> = []

interface Modules { tls: typeof nodeTls, https: typeof nodeHttps }

async function shimModules (): Promise<Modules> {
  const tls = (await import('../tls.js')).default
  const https = await import('../../http/https.js')
  return { tls, https } as unknown as Modules
}

const node: Modules = { tls: nodeTls, https: nodeHttps }

beforeEach(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } }
})

afterEach(() => {
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
  for (const close of closers.splice(0)) close()
  delete (globalThis as { orivon?: unknown }).orivon
  vi.resetModules()
  vi.restoreAllMocks()
})

/** A server of Node's that answers what it reads, and its port. */
async function echoServer (): Promise<number> {
  const server = nodeTls.createServer(PAIR, (socket) => { socket.on('error', () => {}); socket.on('data', (data) => { socket.end(data) }) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  closers.push(() => { server.close() })
  return (server.address() as nodeNet.AddressInfo).port
}

describe('NODE_TLS_REJECT_UNAUTHORIZED', () => {
  /** What an unverified server answers a connect with each of these options. */
  async function connects ({ tls }: Modules, port: number): Promise<string[]> {
    const one = async (options: Record<string, unknown>): Promise<string> => await new Promise((resolve) => {
      const socket = tls.connect({ port, host: '127.0.0.1', minVersion: 'TLSv1.3', ...options }, () => { resolve(`authorized=${String(socket.authorized)}`); socket.destroy() })
      socket.on('error', (error: NodeJS.ErrnoException) => { resolve(String(error.code)) })
    })
    const out = [await one({})]
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    out.push(await one({}), await one({ rejectUnauthorized: undefined }), await one({ rejectUnauthorized: true }))
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    out.push(await one({}))
    return out
  }

  it('turns verification off for a connect that names none, as Node does, and warns once', async () => {
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    const port = await echoServer()
    const expected = await connects(node, port)
    warn.mockClear()
    expect(await connects(await shimModules(), port)).toEqual(expected)
    expect(expected[1]).toBe('authorized=false')
    expect(warn.mock.calls.filter(([text]) => String(text).includes('NODE_TLS_REJECT_UNAUTHORIZED'))).toHaveLength(1)
  })

  it('reaches the connections the browser makes', async () => {
    const asked: unknown[] = []
    ;(globalThis as { orivon?: unknown }).orivon = { net: { connectSecure: async (options: { rejectUnauthorized?: boolean }) => { asked.push(options.rejectUnauthorized); throw new Error('stop') } } }
    const { tls } = await shimModules()
    vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    await new Promise<void>((resolve) => { tls.connect(443, 'example.invalid').on('error', () => { resolve() }) })
    expect(asked).toEqual([false])
  })
})

describe('a server side upgraded by hand', () => {
  async function failedHandshake ({ tls }: Modules): Promise<string[]> {
    const log: string[] = []
    await new Promise<void>((resolve) => {
      const server = nodeNet.createServer((raw) => {
        const socket = new tls.TLSSocket(raw, { isServer: true, ...PAIR })
        socket.on('error', (error: NodeJS.ErrnoException) => { log.push(`error ${String(error.code)}`) })
        socket.on('close', (hadError) => { log.push(`close ${String(hadError)}`); server.close(); resolve() })
      })
      server.listen(0, '127.0.0.1', () => {
        const client = nodeNet.connect((server.address() as nodeNet.AddressInfo).port, '127.0.0.1', () => { client.write(Buffer.alloc(64, 42)) })
        client.on('error', () => {})
        closers.push(() => { client.destroy() })
      })
    })
    return log
  }

  it('tells its socket of a failed handshake, as Node does', async () => {
    const expected = await failedHandshake(node)
    expect(expected).toEqual(['error ERR_SSL_WRONG_VERSION_NUMBER', 'close true'])
    expect(await failedHandshake(await shimModules())).toEqual(expected)
  })
})

/** A plain socket, connected, connecting or wrapped in a stream of the program's own, upgraded by `tls.connect`. */
describe('a socket upgraded with tls.connect({ socket })', () => {
  async function upgraded ({ tls }: Modules, port: number, kind: 'connected' | 'connecting' | 'stream'): Promise<string[]> {
    const log: string[] = []
    const raw = nodeNet.connect(port, '127.0.0.1')
    closers.push(() => { raw.destroy() })
    let under: Duplex = raw
    if (kind === 'connected') await new Promise<void>((resolve) => { raw.once('connect', () => { resolve() }) })
    if (kind === 'stream') {
      under = new Duplex({ read () {}, write (chunk, _, callback) { raw.write(chunk as Buffer, callback) } })
      raw.on('data', (data) => { under.push(data) })
      raw.on('end', () => { under.push(null) })
    }
    await new Promise<void>((resolve) => {
      const socket = tls.connect({ socket: under, ca: certs.CA, servername: 'localhost' }, () => { log.push(`secure connecting=${String(socket.connecting)}`); socket.end('x') })
      log.push(`made connecting=${String(socket.connecting)} ${socket.readyState} pending=${String(socket.pending)}`)
      socket.on('connect', () => { log.push('connect') })
      socket.on('data', (data) => { log.push(`data ${String(data)}`) })
      socket.on('error', (error: NodeJS.ErrnoException) => { log.push(`error ${String(error.code)}`) })
      socket.on('close', () => { resolve() })
    })
    return log
  }

  it.each(['connected', 'connecting', 'stream'] as const)('is connecting only while a %s socket under it is, as Node\'s', async (kind) => {
    const port = await echoServer()
    const expected = await upgraded(node, port, kind)
    expect(await upgraded(await shimModules(), port, kind)).toEqual(expected)
  })
})

describe('a secure server given something that is not options', () => {
  const refusal = (make: () => unknown): string => {
    try { make(); return 'taken' } catch (error) { const { code, message } = error as NodeJS.ErrnoException; return `${String(code)} ${message}` }
  }

  it.each([['a string', 'x'], ['an array', []], ['a number', 42], ['a boolean', true], ['an SNICallback that is no function', { SNICallback: 'x' }]])(
    'refuses %s with Node\'s error', async (_, given) => {
      const shim = await shimModules()
      for (const name of ['tls', 'https'] as const) {
        const create = (modules: Modules): (given: never) => unknown => modules[name].createServer as (given: never) => unknown
        const expected = refusal(() => create(node)(given as never))
        expect(expected).not.toBe('taken')
        expect(refusal(() => create(shim)(given as never))).toBe(expected)
      }
    })
})

describe('a client side made by hand', () => {
  it('sends nothing until it is written to, as Node\'s does', async () => {
    const heard = async ({ tls }: Modules): Promise<string[]> => {
      const log: string[] = []
      const server = nodeNet.createServer((socket) => { socket.on('error', () => {}); socket.once('data', (data) => { log.push(`handshake record ${String(data[0])}`) }) })
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
      const raw = nodeNet.connect((server.address() as nodeNet.AddressInfo).port, '127.0.0.1')
      closers.push(() => { raw.destroy(); server.close() })
      const socket = new tls.TLSSocket(raw)
      socket.on('error', () => {})
      await new Promise((resolve) => setTimeout(resolve, 300))
      log.push(`connecting=${String(socket.connecting)} then write`)
      socket.write('x')
      await vi.waitFor(() => { expect(log).toHaveLength(2) }, { timeout: 30_000 })
      return log
    }
    const expected = await heard(node)
    expect(await heard(await shimModules())).toEqual(expected)
  })

  it('gives the class that makes a socket of any stream, which got takes when it loads', async () => {
    const echoed = async ({ tls }: Modules): Promise<string[]> => {
      const socket = new tls.TLSSocket(new PassThrough() as never) as unknown as { _handle: { _parentWrap: object } }
      const Wrapper = socket._handle._parentWrap.constructor as new (stream: PassThrough) => nodeNet.Socket & { _handle: object }
      const wrapped = new Wrapper(new PassThrough())
      const log = [Wrapper.name, typeof wrapped._handle, wrapped.readyState]
      wrapped.on('data', (data) => { log.push(`data ${String(data)}`) })
      wrapped.on('end', () => { log.push('end') })
      await new Promise<void>((resolve) => { wrapped.on('close', () => { resolve() }); wrapped.end('hey') })
      return log
    }
    const expected = await echoed(node)
    expect(await echoed(await shimModules())).toEqual(expected)
  })
})

describe('TLS over a local socket path', () => {
  async function asked ({ https }: Modules, path: string): Promise<string> {
    const server = https.createServer(PAIR, (request, response) => { response.end(`local ${String(request.url)}`) })
    await new Promise<void>((resolve) => { server.listen(path, resolve) })
    closers.push(() => { server.closeAllConnections(); server.close() })
    return await new Promise((resolve) => {
      https.get({ socketPath: path, path: '/x', ca: certs.CA, servername: 'localhost', agent: false }, (response) => {
        let body = ''
        response.on('data', (data) => { body += String(data) })
        response.on('end', () => { resolve(body) })
      }).on('error', (error: NodeJS.ErrnoException) => { resolve(String(error.code)) })
    })
  }

  // Node listens on no socket file on Windows.
  it.skipIf(process.platform === 'win32')('serves and asks as Node does', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'tls-local-'))
    closers.push(() => { rmSync(folder, { recursive: true, force: true }) })
    const expected = await asked(node, join(folder, 'node.sock'))
    expect(expected).toBe('local /x')
    expect(await asked(await shimModules(), join(folder, 'shim.sock'))).toBe(expected)
  })
})
