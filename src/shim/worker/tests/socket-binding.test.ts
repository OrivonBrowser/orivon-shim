import { describe, expect, it, vi } from 'vitest'
import { openAtScope } from '../../bind-scope.js'
import { socketErrorCode, socketFailure } from '../../wasi-p2/addresses.js'
import { WasiTerminated } from '../../wasi/termination.js'
import { createNetSession } from '../integration-component-net.js'
import type { NetRequest, NetValue } from '../integration-component-protocol.js'
import { createSocketBinding, netError, valueOf } from '../socket-binding.js'
import type { NetCall } from '../socket-binding.js'
import { fakeBridge } from './support/fake-bridge.js'
import type { FakeBridgeSocket } from './support/fake-bridge.js'

/** A binding whose requests go straight to a host document's session over a fake bridge, as the Worker's messages would. */
function wired (): { net: ReturnType<typeof createSocketBinding>, bridge: ReturnType<typeof fakeBridge>, asked: NetRequest[] } {
  const bridge = fakeBridge()
  const session = createNetSession(bridge)
  const asked: NetRequest[] = []
  const call: NetCall = async (request): Promise<NetValue> => {
    asked.push(request)
    return valueOf(await session.handle(request))
  }
  return { net: createSocketBinding(call), bridge, asked }
}

const read = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<number[] | null> => {
  const { done, value } = await reader.read()
  return done ? null : [...value]
}

describe('wasi:sockets over the host document', () => {
  it('connects and carries the bytes of the socket in both directions', async () => {
    const { net, bridge, asked } = wired()
    const socket = await net.connect({ host: 'node.example', port: 8333 })
    expect(asked).toEqual([{ op: 'connect', host: 'node.example', port: 8333 }])
    expect(socket).toMatchObject({ remoteAddress: '93.184.216.34', remotePort: 80, localAddress: '10.1.1.1', localPort: 50_000 })
    const writer = socket.writable.getWriter()
    await writer.write(new Uint8Array([1, 2, 3]))
    expect([...bridge.sockets[0]!.written[0]!]).toEqual([1, 2, 3])
    bridge.sockets[0]!.receive(9, 8)
    const reader = socket.readable.getReader()
    expect(await read(reader)).toEqual([9, 8])
    bridge.sockets[0]!.peerEnds()
    expect(await read(reader)).toBeNull()
  })

  it('does not carry the port a program bound its socket to, so the browser connects from a port of its own choosing', async () => {
    const { net, asked } = wired()
    const socket = await net.connect({ host: 'node.example', port: 8333, localPort: 51_111 })
    expect(asked).toEqual([{ op: 'connect', host: 'node.example', port: 8333 }])
    expect(socket.localPort).toBe(50_000)
  })

  it('splits a long write into the round trips the host document accepts', async () => {
    const { net, bridge } = wired()
    const socket = await net.connect({ host: 'node.example', port: 1 })
    await socket.writable.getWriter().write(new Uint8Array(150_000))
    expect(bridge.sockets[0]!.written.map((chunk) => chunk.byteLength)).toEqual([65_536, 65_536, 18_928])
  })

  it('half-closes on close of the writable, resets on abort, and closes the socket once on close', async () => {
    const { net, bridge } = wired()
    const socket = await net.connect({ host: 'node.example', port: 1 })
    await socket.writable.getWriter().close()
    expect(bridge.sockets[0]!.ended).toBe(true)
    const other = await net.connect({ host: 'node.example', port: 2 })
    await other.writable.getWriter().abort('stop')
    expect(bridge.sockets[1]!.aborted).toBe(true)
    await socket.close()
    await socket.close()
    expect(bridge.sockets[0]!.closed).toBe(1)
    await socket.closed
  })

  it('passes the options of the socket through', async () => {
    const { net, bridge } = wired()
    const socket = await net.connect({ host: 'node.example', port: 1 })
    await socket.setNoDelay(true)
    await socket.setKeepAlive(true, 1000)
    expect(bridge.sockets[0]).toMatchObject({ noDelay: true, keepAlive: [true, 1000] })
  })

  it('looks a name up through the browser', async () => {
    const { net } = wired()
    expect(await net.lookup({ hostname: 'a.example' })).toEqual([{ address: '93.184.216.34', family: 'IPv4' }])
  })

  it('fails as the browser failed, with the platform code the socket error is named from', async () => {
    const { net, bridge } = wired()
    bridge.refuse = Object.assign(new Error('x'), { code: 'unreachable', platformCode: 'ECONNREFUSED' })
    const failure = await net.connect({ host: 'node.example', port: 1 }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'unreachable', platformCode: 'ECONNREFUSED' })
    expect(socketErrorCode(failure)).toBe('connection-refused')
  })

  it('turns a revoked grant into a termination of the component, from a read and from a write', async () => {
    const { net, bridge } = wired()
    const socket = await net.connect({ host: 'node.example', port: 1 })
    const reading = socket.readable.getReader().read().catch((error: unknown) => error)
    bridge.sockets[0]!.peerEnds('revoked')
    expect(socketFailure(await reading)).toBeInstanceOf(WasiTerminated)
    const other = await net.connect({ host: 'node.example', port: 2 })
    bridge.sockets[1]!.failWrite = Object.assign(new Error('x'), { code: 'revoked' })
    expect(socketFailure(await other.writable.getWriter().write(new Uint8Array([1])).catch((error: unknown) => error))).toBeInstanceOf(WasiTerminated)
  })
})

describe('a listener and a datagram socket over the host document', () => {
  it('opens a listener at the scope it asks and hands each accepted connection over as a socket of the session', async () => {
    const { net, bridge, asked } = wired()
    const server = await net.listen({ port: 8333, scope: 'network' })
    expect(asked).toEqual([{ op: 'listen', port: 8333, scope: 'network' }])
    expect(bridge.binds).toEqual([{ op: 'listen', port: 8333, scope: 'network' }])
    expect(server).toMatchObject({ localAddress: '127.0.0.1', localPort: 8333 })
    const reader = server.connections.getReader()
    const next = reader.read()
    await vi.waitFor(() => { expect(bridge.servers[0]!.demanded).toBe(1) })
    const peer = bridge.servers[0]!.accept()
    const { value: socket } = await next
    expect(socket).toBeDefined()
    ;(peer as FakeBridgeSocket).receive(4, 5)
    expect(await read(socket!.readable.getReader())).toEqual([4, 5])
    await server.close()
    expect(bridge.servers[0]!.closed).toBe(1)
  })

  it('asks the browser again at the narrower scope when a network bind is refused, and no wider', async () => {
    const { net, bridge } = wired()
    bridge.refuseScope.add('network')
    const server = await openAtScope(async (scope) => await net.listen({ port: 0, scope }), 'network')
    expect(bridge.binds.map((bind) => bind.scope)).toEqual(['network', 'local'])
    await server.close()
    bridge.refuseScope.add('local')
    await expect(openAtScope(async (scope) => await net.listen({ port: 0, scope }), 'network')).rejects.toMatchObject({ code: 'denied' })
    await expect(openAtScope(async (scope) => await net.udpBind({ port: 0, scope }), 'network')).rejects.toMatchObject({ code: 'denied' })
    expect(bridge.binds.map((bind) => bind.scope).slice(2)).toEqual(['network', 'local', 'network', 'local'])
  })

  it('carries the browser\'s refusal of a bind as its own code, for a listener and for a datagram socket', async () => {
    const { net, bridge } = wired()
    bridge.refuse = Object.assign(new Error('no grant'), { code: 'denied' })
    await expect(net.listen({ port: 0, scope: 'local' })).rejects.toMatchObject({ code: 'denied' })
    await expect(net.udpBind({ port: 0, scope: 'local' })).rejects.toMatchObject({ code: 'denied' })
  })

  it('refuses a scope that is neither local nor network before the browser is asked', async () => {
    const { net, asked } = wired()
    await expect(net.listen({ port: 0, scope: 'any' as unknown as 'local' })).rejects.toMatchObject({ code: 'invalid' })
    await expect(net.udpBind({ port: '0' as unknown as number, scope: 'local' })).rejects.toMatchObject({ code: 'invalid' })
    expect(asked).toEqual([])
  })

  it('receives datagrams with their sender, and sends one to an address and port of its choosing', async () => {
    const { net, bridge, asked } = wired()
    const udp = await net.udpBind({ port: 6881, scope: 'local' })
    expect(asked).toEqual([{ op: 'udp-bind', port: 6881, scope: 'local' }])
    expect(udp).toMatchObject({ localAddress: '127.0.0.1', localPort: 6881, droppedInbound: 0, droppedOutbound: 0 })
    const reader = udp.readable.getReader()
    const next = reader.read()
    await vi.waitFor(() => { expect(asked.at(-1)).toEqual({ op: 'udp-recv', socket: expect.any(Number) as number }) })
    bridge.udps[0]!.receive({ data: new Uint8Array([7, 8]), address: '203.0.113.9', port: 51_413 })
    const { value } = await next
    expect(value).toMatchObject({ address: '203.0.113.9', port: 51_413 })
    expect([...value!.data]).toEqual([7, 8])
    expect(bridge.udps[0]!.consumed).toEqual([[1, 2]])
    const writer = udp.writable.getWriter()
    await writer.write({ data: new Uint8Array([1, 2, 3]), address: '203.0.113.9', port: 51_413, family: 'IPv4' })
    expect(bridge.udps[0]!.sent).toHaveLength(1)
    expect(bridge.udps[0]!.sent[0]).toMatchObject({ address: '203.0.113.9', port: 51_413 })
    await udp.close()
    expect(bridge.udps[0]!.closed).toBe(1)
  })

  it('hands over what the browser refused to send apart from what arrives', async () => {
    const { net, bridge, asked } = wired()
    const udp = await net.udpBind({ port: 6881, scope: 'local' })
    const refused = udp.refusals.getReader().read()
    const reader = udp.readable.getReader()
    const next = reader.read()
    await vi.waitFor(() => { expect(asked.at(-1)).toEqual({ op: 'udp-recv', socket: expect.any(Number) as number }) })
    bridge.udps[0]!.refuses('203.0.113.9', 51_413)
    expect((await refused).value).toEqual({ address: '203.0.113.9', port: 51_413, code: 'denied' })
    bridge.udps[0]!.receive({ data: new Uint8Array([7]) })
    expect([...(await next).value!.data]).toEqual([7])
    await udp.close()
  })

  it('resets a connection while a write to it is still under way', async () => {
    const { net, bridge, asked } = wired()
    const socket = await net.connect({ host: 'node.example', port: 1 })
    bridge.sockets[0]!.write = async () => { await new Promise(() => {}) }
    void socket.writable.getWriter().write(new Uint8Array([1])).catch(() => {})
    await vi.waitFor(() => { expect(asked.at(-1)).toMatchObject({ op: 'write' }) })
    await socket.reset!()
    expect(bridge.sockets[0]!.aborted).toBe(true)
  })

  it('a connection that names no host or port', async () => {
    const { net, asked } = wired()
    await expect(net.connect({ host: 5 as unknown as string, port: 1 })).rejects.toMatchObject({ code: 'invalid' })
    await expect(net.lookup({ hostname: undefined as unknown as string })).rejects.toMatchObject({ code: 'invalid' })
    expect(asked).toEqual([])
  })

  it('an answer that is not the kind it asked for', async () => {
    const net = createSocketBinding(async () => ({ kind: 'done' }))
    await expect(net.connect({ host: 'a.example', port: 1 })).rejects.toMatchObject({ code: 'unavailable' })
    expect(netError('denied', 'x')).toMatchObject({ code: 'denied' })
  })
})
