// listen, close and listen again on one port, as a page does it in one turn: React's Strict Mode runs an effect, its
// cleanup and the effect again, so a server in an effect is listened, closed and listened for once more before any
// answer comes back. Each expected order is what Node 24 (24.11.1 and 24.22.2, Linux) did with the same calls on
// real ports; where the shim cannot follow it, the test says so. The broker is tests/support/fake-port-broker.ts,
// which holds a port from the moment a listen arrives until the close of its handle is answered, as the real one does.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Server } from '../server.js'
import { createServer } from '../net.js'
import { Socket as UdpSocket } from '../dgram-socket.js'
import { releasesUnderWay } from '../../port-releases.js'
import { createFakePortBroker } from '../../tests/support/fake-port-broker.js'
import { createFakeTcpSocket } from '../../tests/support/fake-tcp-socket.js'
import type { EventEmitter } from 'events'
import type { Orivon } from '../../../contracts/capability-api.js'

type Coded = Error & { code?: string, errno?: number, syscall?: string, address?: string, port?: number }

/** Writes each `listening`, `close` and `error` of `emitter` into `seen`, as `s1 listening` or `s2 error EADDRINUSE`. */
function watch (seen: string[], name: string, emitter: EventEmitter): void {
  for (const event of ['listening', 'close', 'error']) {
    emitter.on(event, (error?: Coded) => seen.push(event === 'error' ? `${name} error ${String(error?.code)}` : `${name} ${event}`))
  }
}

const closeCallback = (seen: string[], name: string) => (error?: Coded): void => { seen.push(`${name} close-callback ${error?.code ?? 'undefined'}`) }
const listenCallback = (seen: string[], name: string) => (): void => { seen.push(`${name} listen-callback`) }

/** Waits until `name` has listened or failed, so a test that is wrong ends on its own words, not on a timeout. */
async function settled (seen: string[], name: string): Promise<void> {
  await vi.waitFor(() => expect(seen.some((line) => line === `${name} listening` || line.startsWith(`${name} error`))).toBe(true))
}

/** Hands the listener holding `port` one connection and waits for `name` to take it. */
async function connectTo (broker: ReturnType<typeof createFakePortBroker>, port: number, seen: string[], name: string): Promise<void> {
  broker.listener(port)?.deliver(createFakeTcpSocket().socket)
  await vi.waitFor(() => expect(seen).toContain(`${name} connection`))
}

function servers (broker: ReturnType<typeof createFakePortBroker>, seen: string[], ...names: string[]): Server[] {
  return names.map((name) => {
    const server = new Server(broker.listen, {}, () => { seen.push(`${name} connection`) })
    watch(seen, name, server)
    return server
  })
}

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

/** The same servers made by `net.createServer`, as a page makes them: its listen asks a busy broker again. */
function createdServers (broker: ReturnType<typeof createFakePortBroker>, seen: string[], ...names: string[]): Server[] {
  ;(globalThis as GlobalWithOrivon).orivon = { net: { listen: broker.listen } } as unknown as Orivon
  return names.map((name) => {
    const server = createServer(() => { seen.push(`${name} connection`) })
    watch(seen, name, server)
    return server
  })
}

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
})

describe('listen, close, listen on one port with two servers', () => {
  it('ends with the second server listening when the first is closed before the broker answered it (a server in a React effect under Strict Mode)', async () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [first, second] = servers(broker, seen, 's1', 's2') as [Server, Server]
    first.listen(8080, '127.0.0.1', listenCallback(seen, 's1'))
    first.close(closeCallback(seen, 's1'))
    second.listen(8080, '127.0.0.1', listenCallback(seen, 's2'))
    await settled(seen, 's2')
    await connectTo(broker, 8080, seen, 's2')

    expect(seen).toEqual(['s1 close', 's1 close-callback ERR_SERVER_NOT_RUNNING', 's2 listening', 's2 listen-callback', 's2 connection'])
    expect(second.address()).toEqual({ address: '127.0.0.1', port: 8080, family: 'IPv4' })
    expect([first.listening, first.address(), second.listening]).toEqual([false, null, true])
    // The second request reached the broker only once it had let the first one's port go.
    expect(broker.log).toEqual(['tcp listen 8080', 'tcp listening 8080', 'tcp close 8080', 'tcp released 8080', 'tcp listen 8080', 'tcp listening 8080'])
  })

  it('does the same with no host, where Node\'s close callback gets no error (it bound in the listen call itself)', async () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [first, second] = servers(broker, seen, 's1', 's2') as [Server, Server]
    first.listen(8080, listenCallback(seen, 's1'))
    first.close(closeCallback(seen, 's1'))
    second.listen(8080, listenCallback(seen, 's2'))
    await settled(seen, 's2')
    await connectTo(broker, 8080, seen, 's2')

    expect(seen).toEqual(['s1 close', 's1 close-callback undefined', 's2 listening', 's2 listen-callback', 's2 connection'])
  })

  it('ends with the second server listening when the first was listening and its handle is still closing', async () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [first, second] = servers(broker, seen, 's1', 's2') as [Server, Server]
    await new Promise<void>((resolve) => { first.listen(8080, '127.0.0.1', resolve) })
    seen.push('-- s1 is listening')
    first.close(closeCallback(seen, 's1'))
    second.listen(8080, '127.0.0.1', listenCallback(seen, 's2'))
    await settled(seen, 's2')
    await connectTo(broker, 8080, seen, 's2')

    expect(seen).toEqual(['s1 listening', '-- s1 is listening', 's1 close', 's1 close-callback undefined', 's2 listening', 's2 listen-callback', 's2 connection'])
    expect(broker.log.slice(2)).toEqual(['tcp close 8080', 'tcp released 8080', 'tcp listen 8080', 'tcp listening 8080'])
  })

  it('sends the listens that wait on one port in the order they were made: the first listens, the next is refused as Node refuses it', async () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [first, second, third] = servers(broker, seen, 's1', 's2', 's3') as [Server, Server, Server]
    first.listen(8080, '127.0.0.1')
    first.close()
    second.listen(8080, '127.0.0.1')
    third.listen(8080, '127.0.0.1')
    await settled(seen, 's2')
    await settled(seen, 's3')

    expect(seen).toEqual(['s1 close', 's2 listening', 's3 error EADDRINUSE'])
  })

  it('never sends a listen that was closed while it waited, and the one behind it still listens', async () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [first, second, third] = servers(broker, seen, 's1', 's2', 's3') as [Server, Server, Server]
    first.listen(8080, '127.0.0.1', listenCallback(seen, 's1'))
    first.close()
    second.listen(8080, '127.0.0.1', listenCallback(seen, 's2'))
    second.close(closeCallback(seen, 's2'))
    third.listen(8080, '127.0.0.1', listenCallback(seen, 's3'))
    await settled(seen, 's3')
    await connectTo(broker, 8080, seen, 's3')

    expect(seen).toEqual(['s1 close', 's2 close', 's2 close-callback ERR_SERVER_NOT_RUNNING', 's3 listening', 's3 listen-callback', 's3 connection'])
    expect(broker.log.filter((line) => line === 'tcp listen 8080')).toHaveLength(2)
  })

  it('lets a listen on another port go at once, in the same turn', () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [first, other] = servers(broker, seen, 's1', 'other') as [Server, Server]
    first.listen(8080, '127.0.0.1')
    first.close()
    other.listen(8081, '127.0.0.1')
    expect(broker.log).toEqual(['tcp listen 8080', 'tcp listen 8081'])
  })

  it('keeps nothing once every release has ended, however many there were', async () => {
    // The table is the realm's: what the tests above started ends first.
    await vi.waitFor(() => expect(releasesUnderWay()).toBe(0))
    const broker = createFakePortBroker()
    const seen: string[] = []
    for (let port = 9000; port < 9200; port += 1) {
      const [server] = servers(broker, seen, `s${port}`) as [Server]
      server.listen(port, '127.0.0.1')
      server.close()
    }
    expect(releasesUnderWay()).toBe(200)
    await vi.waitFor(() => expect(broker.log.filter((line) => line.startsWith('tcp released'))).toHaveLength(200))
    await vi.waitFor(() => expect(releasesUnderWay()).toBe(0))
  })
})

describe('listen, close, listen on the same server', () => {
  it('listens again when closed before the broker answered, calling both listen callbacks once, as Node does', async () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [server] = servers(broker, seen, 's') as [Server]
    server.listen(8080, '127.0.0.1', () => seen.push('s listen-callback-1'))
    server.close(closeCallback(seen, 's'))
    expect(() => server.listen(8080, '127.0.0.1', () => seen.push('s listen-callback-2'))).not.toThrow()
    await settled(seen, 's')
    await connectTo(broker, 8080, seen, 's')

    expect(seen).toEqual(['s close', 's close-callback ERR_SERVER_NOT_RUNNING', 's listening', 's listen-callback-1', 's listen-callback-2', 's connection'])
    expect(server.listening).toBe(true)
  })

  it('listens again when it was listening and its handle is still closing', async () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [server] = servers(broker, seen, 's') as [Server]
    await new Promise<void>((resolve) => { server.listen(8080, '127.0.0.1', resolve) })
    seen.push('-- s is listening')
    server.close(closeCallback(seen, 's'))
    server.listen(8080, '127.0.0.1', () => seen.push('s listen-callback-2'))
    await vi.waitFor(() => expect(seen).toContain('s listen-callback-2'))
    await connectTo(broker, 8080, seen, 's')

    expect(seen).toEqual(['s listening', '-- s is listening', 's close', 's close-callback undefined', 's listening', 's listen-callback-2', 's connection'])
  })

  it('still throws ERR_SERVER_ALREADY_LISTEN for a second listen that no close came between', () => {
    const [server] = servers(createFakePortBroker(), [], 's') as [Server]
    server.listen(8080)
    expect(() => server.listen(8081)).toThrow(expect.objectContaining({ code: 'ERR_SERVER_ALREADY_LISTEN' }))
  })
})

const MAKERS = { 'net.Server': servers, 'net.createServer, which asks a busy broker again': createdServers }

for (const [how, make] of Object.entries(MAKERS)) {
  describe(`two servers that really share a port (${how}): refused after one answer of the broker`, () => {
    it('refuses the second as Node does when the first is listening', async () => {
      const broker = createFakePortBroker()
      const seen: string[] = []
      const [first, second] = make(broker, seen, 's1', 's2') as [Server, Server]
      await new Promise<void>((resolve) => { first.listen(8080, '127.0.0.1', resolve) })
      const error = new Promise<Coded>((resolve) => second.once('error', resolve))
      second.listen(8080, '127.0.0.1', listenCallback(seen, 's2'))

      expect(await error).toMatchObject({ code: 'EADDRINUSE', errno: -98, syscall: 'listen', address: '127.0.0.1', port: 8080, message: 'listen EADDRINUSE: address already in use 127.0.0.1:8080' })
      expect(seen).toEqual(['s1 listening', 's2 error EADDRINUSE'])
      expect(second.listening).toBe(false)
      expect(broker.log).toEqual(['tcp listen 8080', 'tcp listening 8080', 'tcp listen 8080', 'tcp refused 8080'])
    })

    it('refuses the second when both listen in one turn and neither is closed: nothing waits without a release', async () => {
      const broker = createFakePortBroker()
      const seen: string[] = []
      const [first, second] = make(broker, seen, 's1', 's2') as [Server, Server]
      first.listen(8080, '127.0.0.1')
      second.listen(8080, '127.0.0.1')
      expect(broker.log).toEqual(['tcp listen 8080', 'tcp listen 8080'])
      await settled(seen, 's2')
      expect(seen).toEqual(['s1 listening', 's2 error EADDRINUSE'])
      expect(broker.log).toEqual(['tcp listen 8080', 'tcp listen 8080', 'tcp listening 8080', 'tcp refused 8080'])
    })

    it('sends a waiting listen once the broker refused the one it waited on, and reports its own refusal as Node does', async () => {
      const broker = createFakePortBroker()
      broker.occupy('tcp', 8080)
      const seen: string[] = []
      const [first, second] = make(broker, seen, 's1', 's2') as [Server, Server]
      const error = new Promise<Coded>((resolve) => second.once('error', resolve))
      first.listen(8080, '127.0.0.1', listenCallback(seen, 's1'))
      first.close(closeCallback(seen, 's1'))
      second.listen(8080, '127.0.0.1', listenCallback(seen, 's2'))

      expect(await error).toMatchObject({ code: 'EADDRINUSE', errno: -98, syscall: 'listen', address: '127.0.0.1', port: 8080 })
      expect(seen).toEqual(['s1 close', 's1 close-callback ERR_SERVER_NOT_RUNNING', 's2 error EADDRINUSE'])
      expect(broker.log).toEqual(['tcp listen 8080', 'tcp refused 8080', 'tcp listen 8080', 'tcp refused 8080'])
    })
  })
}

describe('dgram: bind, close, bind on one port', () => {
  function sockets (broker: ReturnType<typeof createFakePortBroker>, seen: string[], ...names: string[]): UdpSocket[] {
    return names.map((name) => {
      const socket = new UdpSocket(broker.udpBind)
      watch(seen, name, socket)
      socket.on('message', (message: Uint8Array) => seen.push(`${name} message ${new TextDecoder().decode(message)}`))
      return socket
    })
  }

  it('ends with the second socket bound when the first is closed before the broker answered it', async () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [first, second] = sockets(broker, seen, 'u1', 'u2') as [UdpSocket, UdpSocket]
    first.bind(6881, '127.0.0.1', () => seen.push('u1 bind-callback'))
    first.close(() => seen.push('u1 close-callback'))
    second.bind(6881, '127.0.0.1', () => seen.push('u2 bind-callback'))
    await settled(seen, 'u2')
    broker.udpSocket(6881)?.deliver({ data: new TextEncoder().encode('ping'), address: '127.0.0.1', port: 40000, family: 'IPv4' })
    await vi.waitFor(() => expect(seen).toContain('u2 message ping'))

    expect(seen).toEqual(['u1 close', 'u1 close-callback', 'u2 listening', 'u2 bind-callback', 'u2 message ping'])
    // The address is looked up before the bind, as in Node, so the first never reached the broker.
    expect(broker.log).toEqual(['udp bind 6881', 'udp bound 6881'])
  })

  it('ends with the second socket bound when the first was bound and its handle is still closing', async () => {
    const broker = createFakePortBroker()
    const seen: string[] = []
    const [first, second] = sockets(broker, seen, 'u1', 'u2') as [UdpSocket, UdpSocket]
    await new Promise<void>((resolve) => { first.bind(6881, '127.0.0.1', resolve) })
    seen.push('-- u1 is bound')
    first.close()
    second.bind(6881, '127.0.0.1', () => seen.push('u2 bind-callback'))
    await settled(seen, 'u2')

    expect(seen).toEqual(['u1 listening', '-- u1 is bound', 'u1 close', 'u2 listening', 'u2 bind-callback'])
  })

  it('reports no error for a closed socket whose bind the broker refused, and the one behind it gets its own refusal', async () => {
    const broker = createFakePortBroker()
    broker.occupy('udp', 6881)
    const seen: string[] = []
    const [first, second] = sockets(broker, seen, 'u1', 'u2') as [UdpSocket, UdpSocket]
    first.bind(6881, '127.0.0.1')
    first.close(() => seen.push('u1 close-callback'))
    second.bind(6881, '127.0.0.1')
    await settled(seen, 'u2')
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(seen).toEqual(['u1 close', 'u1 close-callback', 'u2 error EADDRINUSE'])
  })
})
