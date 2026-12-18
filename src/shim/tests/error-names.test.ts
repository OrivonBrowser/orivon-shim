// An error the shim raises in place of a Node error reads as Node's: `name`, `message`, `String(error)` and the first
// line of the stack are the ones Node 24 gives, and `code`, `errno`, `syscall`, `address`, `port` and `hostname` are
// Node's fields. What the browser answered stays on `orivonCode`. The tests that name a real Node error build it
// with this file's own `node:*` imports (a test file gets Node's builtins, the shim's modules get the page's), so
// the expected text is what the running Node says, not what this file believes it says. The shim answers as Node on
// Linux, so on a host that is not Linux the expected `errno` is Linux's number for the code the running Node raised.

import { createServer as realNetServer, connect as realConnect, type Server as RealServer } from 'node:net'
import { createServer as realHttpServer } from 'node:http'
import { createSocket as realDgram } from 'node:dgram'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../contracts/capability-api.js'
import { Server as NetServer } from '../net/server.js'
import { Socket, kDial } from '../net/socket.js'
import { Socket as DgramSocket } from '../net/dgram-socket.js'
import { Server as HttpServer, kListen } from '../http/server.js'
import { toNodeError } from '../node-errors.js'
import { createFakeTcpSocket } from './support/fake-tcp-socket.js'
import { asLinuxErrno } from './support/linux-errno.js'

type Emitter = { once: (event: 'error', listener: (error: Error) => void) => unknown }

/** What a program prints, compares or branches on in an error. */
function view (error: unknown): Record<string, unknown> {
  const e = error as Error & Record<string, unknown>
  return {
    isError: e instanceof Error,
    name: e.name,
    message: e.message,
    string: String(e),
    stack: (e.stack ?? '').split('\n')[0],
    code: e.code,
    errno: e.errno,
    syscall: e.syscall,
    address: e.address,
    port: e.port,
    hostname: e.hostname
  }
}

/** `view` of an error the host's Node raised, its errno numbered as Node on Linux numbers it: the shim answers as Node on Linux, and libuv numbers a code by the host system. Every other field stays the host's own. */
function nodeView (error: unknown): Record<string, unknown> {
  const seen = view(error)
  return { ...seen, errno: asLinuxErrno(seen.code, seen.errno) }
}

const failure = async (emitter: Emitter): Promise<Error> => await new Promise((resolve) => { emitter.once('error', resolve) })

/** The broker's answers, as it words them: its own name and a fixed sentence, the errno on `platformCode`. */
const brokerError = (code: string, message: string, platformCode?: string): Error =>
  Object.assign(new Error(message), { name: 'OrivonError', code, ...(platformCode === undefined ? {} : { platformCode }) })

const holders: RealServer[] = []

/** A real server holding a loopback port, and a real port nobody listens on. */
async function heldPort (): Promise<number> {
  const server = realNetServer()
  holders.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return (server.address() as { port: number }).port
}

async function freePort (): Promise<number> {
  const server = realNetServer()
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  return port
}

afterEach(async () => {
  for (const server of holders.splice(0)) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  delete (globalThis as { orivon?: Orivon }).orivon
  vi.resetModules()
})

describe('a listen or a bind on a port that is taken', () => {
  it('through net reads as Node\'s: Error: listen EADDRINUSE: address already in use 127.0.0.1:<port>', async () => {
    const port = await heldPort()
    const real = await failure(realNetServer().listen(port, '127.0.0.1'))
    const server = new NetServer(async () => { throw brokerError('limit', 'no free port in the granted range', 'EADDRINUSE') })
    const shim = failure(server)
    server.listen(port, '127.0.0.1')
    const error = await shim

    expect(view(error)).toEqual(nodeView(real))
    expect(String(error)).toBe(`Error: listen EADDRINUSE: address already in use 127.0.0.1:${String(port)}`)
    expect((error as { orivonCode?: string }).orivonCode).toBe('limit')
  })

  it('through http reads as Node\'s too', async () => {
    const port = await heldPort()
    const real = await failure(realHttpServer().listen(port, '127.0.0.1'))
    const server = new HttpServer({ [kListen]: async () => { throw brokerError('limit', 'no free port in the granted range', 'EADDRINUSE') } })
    const shim = failure(server)
    server.listen(port, '127.0.0.1')
    const error = await shim

    expect(view(error)).toEqual(nodeView(real))
    expect(error.name).toBe('Error')
    expect((error as { orivonCode?: string }).orivonCode).toBe('limit')
  })

  it('through dgram reads as Node\'s: Error: bind EADDRINUSE 127.0.0.1:<port>', async () => {
    const holder = realDgram('udp4')
    await new Promise<void>((resolve) => { holder.bind(0, '127.0.0.1', resolve) })
    const { port } = holder.address()
    try {
      const rival = realDgram('udp4')
      const real = failure(rival)
      rival.bind(port, '127.0.0.1')
      const expected = await real
      rival.close()

      const socket = new DgramSocket(async () => { throw brokerError('limit', 'no free port in the granted range', 'EADDRINUSE') })
      const shim = failure(socket)
      socket.bind(port, '127.0.0.1')
      const error = await shim

      expect(view(error)).toEqual(nodeView(expected))
      expect((error as { orivonCode?: string }).orivonCode).toBe('limit')
    } finally {
      holder.close()
    }
  })
})

describe('a connect that is refused', () => {
  it('reads as Node\'s: Error: connect ECONNREFUSED 127.0.0.1:<port>', async () => {
    const port = await freePort()
    const real = await failure(realConnect(port, '127.0.0.1'))
    const socket = new Socket({ [kDial]: async () => { throw brokerError('unreachable', 'the network operation failed', 'ECONNREFUSED') } })
    const shim = failure(socket)
    socket.connect(port, '127.0.0.1')
    const error = await shim

    expect(view(error)).toEqual(nodeView(real))
    expect(String(error)).toBe(`Error: connect ECONNREFUSED 127.0.0.1:${String(port)}`)
    expect((error as { orivonCode?: string }).orivonCode).toBe('unreachable')
  })

  it('reads as Node\'s when the browser names no errno: the code its own answer stands for', async () => {
    const socket = new Socket({ [kDial]: async () => { throw brokerError('timeout', 'the operation timed out') } })
    const shim = failure(socket)
    socket.connect(443, '203.0.113.9')
    const error = await shim

    expect(String(error)).toBe('Error: connect ETIMEDOUT 203.0.113.9:443')
    expect(view(error)).toMatchObject({ name: 'Error', code: 'ETIMEDOUT', errno: -110, syscall: 'connect', address: '203.0.113.9', port: 443 })
    expect((error as { orivonCode?: string }).orivonCode).toBe('timeout')
  })

  it('through http reads as Node\'s: the request fails with the same error', async () => {
    const port = await freePort()
    const { get } = await import('node:http')
    const real = await failure(get({ host: '127.0.0.1', port }))
    const { createHttpModule } = await import('../http/client.js')
    const http = createHttpModule({ connect: async () => { throw brokerError('unreachable', 'the network operation failed', 'ECONNREFUSED') }, defaultPort: 80 })
    const request = http.get({ host: '127.0.0.1', port })
    const error = await failure(request)

    expect(view(error)).toEqual(nodeView(real))
  })
})

describe('a connection that breaks', () => {
  it('on a read reads as Node\'s: Error: read ECONNRESET, with errno and syscall alone (measured on Node 24)', async () => {
    const fake = createFakeTcpSocket()
    const socket = new Socket({ [kDial]: async () => fake.socket })
    const shim = failure(socket)
    socket.connect(8080, '127.0.0.1')
    await new Promise<void>((resolve) => socket.once('connect', resolve))
    socket.resume()
    fake.fail('reset', 'the connection was reset', 'ECONNRESET')
    const error = await shim

    expect(view(error)).toEqual({
      isError: true, name: 'Error', message: 'read ECONNRESET', string: 'Error: read ECONNRESET', stack: 'Error: read ECONNRESET',
      code: 'ECONNRESET', errno: -104, syscall: 'read', address: undefined, port: undefined, hostname: undefined
    })
    expect((error as { orivonCode?: string }).orivonCode).toBe('reset')
  })
})

describe('a name that does not resolve', () => {
  it('reads as Node\'s: Error: getaddrinfo ENOTFOUND <name>, with the hostname (measured on Node 24)', async () => {
    ;(globalThis as { orivon?: Orivon }).orivon = {
      net: { lookup: async () => { throw brokerError('unreachable', 'the network operation failed', 'ENOTFOUND') } }
    } as unknown as Orivon
    const { lookup } = await import('../net/dns.js')
    const error = await new Promise<Error>((resolve) => { lookup('a..b', (failed) => { resolve(failed as Error) }) })

    expect(view(error)).toEqual({
      isError: true, name: 'Error', message: 'getaddrinfo ENOTFOUND a..b', string: 'Error: getaddrinfo ENOTFOUND a..b', stack: 'Error: getaddrinfo ENOTFOUND a..b',
      code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', address: undefined, port: undefined, hostname: 'a..b'
    })
    expect((error as { orivonCode?: string }).orivonCode).toBe('unreachable')
  })

  it('reads the same through dns.promises, and when the browser gave no errno', async () => {
    ;(globalThis as { orivon?: Orivon }).orivon = {
      net: { lookup: async () => { throw brokerError('unreachable', 'the network operation failed') } }
    } as unknown as Orivon
    const dns = await import('../net/dns.js')
    const error = await dns.promises.lookup('a..b').catch((failed: unknown) => failed as Error)

    expect(String(error)).toBe('Error: getaddrinfo ENOTFOUND a..b')
    expect(view(error)).toMatchObject({ name: 'Error', code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', hostname: 'a..b' })
  })

  it('that the browser refuses is an Error too, with the code the browser gave and the shim\'s own words', async () => {
    ;(globalThis as { orivon?: Orivon }).orivon = {
      net: { lookup: async () => { throw brokerError('denied', 'the lookup was not authorised') } }
    } as unknown as Orivon
    const { lookup } = await import('../net/dns.js')
    const error = await new Promise<Error>((resolve) => { lookup('blocked.example', (failed) => { resolve(failed as Error) }) })

    expect(error.name).toBe('Error')
    expect(String(error)).toBe('Error: orivon: connection denied by capability grant (orivon-node-shim: getaddrinfo denied blocked.example)')
    expect(error).toMatchObject({ code: 'denied', orivonCode: 'denied' })
  })
})

describe('toNodeError: the name', () => {
  it.each(['denied', 'revoked', 'unreachable', 'timeout', 'reset', 'closed', 'limit', 'invalid', 'notFound', 'exists', 'internal', 'unavailable'])(
    'is Error for the browser\'s %s, whatever name the browser put on its own',
    (code) => {
      const error = toNodeError(brokerError(code, 'the browser\'s words'))
      expect(error.name).toBe('Error')
      expect(String(error)).toMatch(/^Error: /)
      expect(error.stack?.split('\n')[0]).toMatch(/^Error: /)
      expect(error.orivonCode).toBe(code)
    }
  )

  it('is Error for an error that crossed a world as a plain object', () => {
    const crossed = { name: 'OrivonError', message: 'tcp.connect is not granted to this origin', code: 'denied' }
    const error = toNodeError(crossed)
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('Error')
    expect(error.orivonCode).toBe('denied')
  })

  it('leaves the name of an error the shim or the app made itself', () => {
    const own = Object.assign(new TypeError('bad arg'), { code: 'ERR_INVALID_ARG_TYPE' })
    expect(toNodeError(own).name).toBe('TypeError')
  })
})
