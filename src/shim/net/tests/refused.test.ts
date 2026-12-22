// A listen, a bind or a connect the browser refuses, through each module an app reaches one by. The browser's answer
// is 'denied' and a sentence that names no port and no host; the app gets Node's error for a call the system
// refused, and a message with what it asked for and the permission for it (`../refused.ts`). The page object here
// refuses every call, as a broker does for an app that holds no network permission.

import { SERVER_PAIR } from '../../tests/support/fake-tls-listen.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeUdpSocket } from '../../tests/support/fake-udp-socket.js'

interface Refusal extends Error { code?: string, errno?: number, syscall?: string, address?: string, port?: number, orivonCode?: string }

/** Every call the page object was asked, as `name` and the options it was given. */
let asked: Array<[string, Record<string, unknown>]> = []

const denial = (words: string): Error => Object.assign(new Error(words), { name: 'OrivonError', code: 'denied' })

function refuseEvery (): void {
  const refuse = (name: string, words: string) => async (opts: Record<string, unknown>) => { asked.push([name, opts]); throw denial(words) }
  ;(globalThis as { orivon?: Orivon }).orivon = {
    net: {
      connect: refuse('connect', 'the connection was not authorised'),
      connectSecure: refuse('connectSecure', 'the connection was not authorised'),
      listen: refuse('listen', 'the listener was not authorised'),
      listenSecure: refuse('listenSecure', 'the listener was not authorised'),
      udpBind: refuse('udpBind', 'the bind was not authorised')
    }
  } as unknown as Orivon
}

const failure = (emitter: { once: (event: 'error', listener: (error: Refusal) => void) => unknown }): Promise<Refusal> =>
  new Promise((resolve) => { emitter.once('error', resolve) })

/** The fields of Node's error a caller tests, and the two the shim adds. */
const shape = (error: Refusal): Record<string, unknown> => ({
  code: error.code, errno: error.errno, syscall: error.syscall, address: error.address, port: error.port, orivonCode: error.orivonCode
})

beforeEach(() => {
  asked = []
  refuseEvery()
})

afterEach(() => {
  delete (globalThis as { orivon?: Orivon }).orivon
  vi.resetModules()
})

describe('a bind the browser refuses', () => {
  it('is Node\'s EACCES with the port asked for, and names the permission, when no address was passed', async () => {
    const dgram = await import('../dgram.js')
    const socket = dgram.createSocket('udp4')
    const refused = failure(socket)
    socket.bind(6771)
    const error = await refused

    expect(error).toBeInstanceOf(Error)
    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'bind', address: '0.0.0.0', port: 6771, orivonCode: 'denied' })
    expect(error.message).toBe(
      'bind EACCES 0.0.0.0:6771 - Orivon refused to bind UDP port 6771 on every interface (the bind was not authorised). ' +
      'It needs 6771 in the ports of net.udp.bind.network, or of net.udp.bind.local for this device only.')
    // Asked wide, then narrowed: the error says what the app asked, nothing of the second ask.
    expect(asked).toEqual([['udpBind', { port: 6771, scope: 'network' }], ['udpBind', { port: 6771, scope: 'local' }]])
    expect(error.message).not.toContain('127.0.0.1')
  })

  it('names the address passed, and the permissions that cover a bind on this device', async () => {
    const dgram = await import('../dgram.js')
    const socket = dgram.createSocket('udp4')
    const refused = failure(socket)
    socket.bind(6771, '127.0.0.1')
    const error = await refused

    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'bind', address: '127.0.0.1', port: 6771, orivonCode: 'denied' })
    expect(error.message).toBe(
      'bind EACCES 127.0.0.1:6771 - Orivon refused to bind UDP port 6771 on 127.0.0.1 (the bind was not authorised). ' +
      'It needs 6771 in the ports of net.udp.bind.local or net.udp.bind.network.')
  })

  it('names no port when the app asked for any, and asks for ports in the permission', async () => {
    const dgram = await import('../dgram.js')
    const socket = dgram.createSocket('udp4')
    const refused = failure(socket)
    socket.bind()
    const error = await refused

    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'bind', address: '0.0.0.0', port: undefined, orivonCode: 'denied' })
    expect('port' in error).toBe(false)
    expect(error.message).toBe(
      'bind EACCES 0.0.0.0 - Orivon refused to bind a free UDP port on every interface (the bind was not authorised). ' +
      'It needs ports in net.udp.bind.network, or in net.udp.bind.local for this device only.')
  })

  it('leaves the socket one the app can bind again, and any other failure as it was', async () => {
    const { Socket } = await import('../dgram-socket.js')
    const bound = createFakeUdpSocket({ localPort: 6771 })
    let calls = 0
    const socket = new Socket(async () => {
      calls += 1
      if (calls === 1) throw denial('the bind was not authorised')
      if (calls === 2) throw Object.assign(new Error('the address is in use'), { name: 'OrivonError', code: 'limit', platformCode: 'EADDRINUSE' })
      return bound.socket
    })

    let refused = failure(socket)
    socket.bind(6771, 'localhost')
    expect((await refused).code).toBe('EACCES')
    refused = failure(socket)
    socket.bind(6771, 'localhost')
    expect(await refused).toMatchObject({ code: 'EADDRINUSE', message: 'bind EADDRINUSE 127.0.0.1:6771' })
    await new Promise<void>((resolve) => { socket.bind(6771, 'localhost', resolve) })
    expect(socket.address().port).toBe(6771)
  })
})

describe('a listen the browser refuses', () => {
  it('through net: Node\'s EACCES, worded as Node words a refused listen, then what was asked', async () => {
    const net = await import('../net.js')
    const server = net.createServer()
    const refused = failure(server)
    server.listen(8080)
    const error = await refused

    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'listen', address: '0.0.0.0', port: 8080, orivonCode: 'denied' })
    expect(error.message).toBe(
      'listen EACCES: permission denied 0.0.0.0:8080 - Orivon refused to listen on TCP port 8080 on every interface ' +
      '(the listener was not authorised). It needs 8080 in the ports of net.tcp.listen.network, or of net.tcp.listen.local for this device only.')
    expect(asked.map(([name, opts]) => [name, opts.scope])).toEqual([['listen', 'network'], ['listen', 'local']])
  })

  it('through net, on a host of this device and a port of the system\'s choosing', async () => {
    const net = await import('../net.js')
    const server = net.createServer()
    const refused = failure(server)
    server.listen({ port: 0, host: 'localhost' })
    const error = await refused

    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'listen', address: 'localhost', port: undefined, orivonCode: 'denied' })
    expect(error.message).toBe(
      'listen EACCES: permission denied localhost - Orivon refused to listen on a free TCP port on localhost ' +
      '(the listener was not authorised). It needs ports in net.tcp.listen.local or net.tcp.listen.network.')
  })

  it.each([
    ['http', async () => (await import('../../http/http.js')).createServer(), 'listen'],
    ['https', async () => (await import('../../http/https.js')).createServer(SERVER_PAIR), 'listen'],
    ['tls', async () => (await import('../tls.js')).createServer(SERVER_PAIR), 'listen']
  ] as const)('through %s: the same error', async (_module, create, call) => {
    const server = await create()
    const refused = failure(server)
    server.listen(8443, '::')
    const error = await refused

    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'listen', address: '::', port: 8443, orivonCode: 'denied' })
    expect(error.message).toBe(
      'listen EACCES: permission denied :::8443 - Orivon refused to listen on TCP port 8443 on every interface ' +
      '(the listener was not authorised). It needs 8443 in the ports of net.tcp.listen.network, or of net.tcp.listen.local for this device only.')
    expect(asked.map(([name]) => name)).toEqual([call, call])
  })
})

describe('a connect the browser refuses', () => {
  it('through net: Node\'s EACCES with the host and the port asked for', async () => {
    const net = await import('../net.js')
    const socket = net.connect({ host: 'peer.example', port: 6881 })
    const error = await failure(socket)

    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'connect', address: 'peer.example', port: 6881, orivonCode: 'denied' })
    expect(error.message).toBe(
      'connect EACCES peer.example:6881 - Orivon refused a connection to peer.example:6881 (the connection was not authorised). ' +
      'It needs peer.example:6881 in the hosts of net.tcp.connect.')
    expect(socket.destroyed).toBe(true)
  })

  it('through tls: the permission is the one for a connection the browser secures', async () => {
    const tls = await import('../tls.js')
    const socket = tls.connect(443, 'tracker.example')
    const error = await failure(socket)

    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'connect', address: 'tracker.example', port: 443, orivonCode: 'denied' })
    expect(error.message).toBe(
      'connect EACCES tracker.example:443 - Orivon refused a TLS connection to tracker.example:443 (the connection was not authorised). ' +
      'It needs tracker.example:443 in the hosts of net.https.connect.')
  })

  it('through http: the request\'s error is the socket\'s', async () => {
    const http = await import('../../http/http.js')
    const request = http.get({ host: 'api.example', port: 8000, path: '/' })
    const error = await failure(request)

    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'connect', address: 'api.example', port: 8000, orivonCode: 'denied' })
    expect(error.message).toContain('Orivon refused a connection to api.example:8000 (the connection was not authorised). It needs api.example:8000 in the hosts of net.tcp.connect.')
    expect(asked.map(([name]) => name)).toEqual(['connect'])
  })

  it('through https: with the port the scheme means when none was written', async () => {
    const https = await import('../../http/https.js')
    const request = https.get('https://api.example/v1')
    const error = await failure(request)

    expect(shape(error)).toEqual({ code: 'EACCES', errno: -13, syscall: 'connect', address: 'api.example', port: 443, orivonCode: 'denied' })
    expect(error.message).toContain('Orivon refused a TLS connection to api.example:443 (the connection was not authorised). It needs api.example:443 in the hosts of net.https.connect.')
    expect(asked.map(([name]) => name)).toEqual(['connectSecure'])
  })

  it('words a failure that is no refusal as Node words it', async () => {
    const { Socket, kDial } = await import('../socket.js')
    const socket = new Socket({ [kDial]: async () => { throw Object.assign(new Error('nobody answered'), { name: 'OrivonError', code: 'unreachable' }) } })
    const refused = failure(socket)
    socket.connect({ host: 'peer.example', port: 6881 })

    expect(await refused).toMatchObject({ name: 'Error', code: 'ECONNREFUSED', syscall: 'connect', address: 'peer.example', port: 6881, orivonCode: 'unreachable', message: 'connect ECONNREFUSED peer.example:6881' })
  })
})
