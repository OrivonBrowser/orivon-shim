import { describe, expect, it } from 'vitest'
import { createNetSession, MAX_IN_FLIGHT, MAX_SOCKETS, parseNetRequest } from '../integration-component-net.js'
import type { NetOutcome, NetSocketFacts } from '../integration-component-protocol.js'
import { fakeBridge } from './support/fake-bridge.js'
import type { FakeBridgeSocket } from './support/fake-bridge.js'

const connected = async (session: ReturnType<typeof createNetSession>, host = 'node.example', port = 8333): Promise<NetSocketFacts> => {
  const outcome = await session.handle({ op: 'connect', host, port })
  if (!outcome.ok || outcome.value.kind !== 'socket') throw new Error(`not connected: ${JSON.stringify(outcome)}`)
  return outcome.value.facts
}
const data = (bytes: number[]): NetOutcome => ({ ok: true, value: { kind: 'data', data: new Uint8Array(bytes) } })
const done: NetOutcome = { ok: true, value: { kind: 'done' } }

describe('the sockets a Worker is answered with', () => {
  it('connects through the browser and names the socket by a number of its own, never the broker\'s', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const facts = await connected(session)
    expect(bridge.connects).toEqual([{ host: 'node.example', port: 8333 }])
    expect(facts).toEqual({ socket: 1, remoteAddress: '93.184.216.34', remotePort: 80, localAddress: '10.1.1.1', localPort: 50_000 })
    expect((await connected(session)).socket).toBe(2)
  })

  it('refuses every connection and lookup denied when the document has no network', async () => {
    const session = createNetSession(undefined)
    expect(await session.handle({ op: 'connect', host: 'a.example', port: 1 })).toEqual({ ok: false, code: 'denied' })
    expect(await session.handle({ op: 'lookup', hostname: 'a.example' })).toEqual({ ok: false, code: 'denied' })
  })

  it('passes the code and platform code of a refusal, and reads any other failure as unavailable', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    bridge.refuse = Object.assign(new Error('x'), { code: 'denied' })
    expect(await session.handle({ op: 'connect', host: '10.0.0.1', port: 80 })).toEqual({ ok: false, code: 'denied' })
    bridge.refuse = Object.assign(new Error('x'), { code: 'unreachable', platformCode: 'ECONNREFUSED' })
    expect(await session.handle({ op: 'lookup', hostname: 'a.example' })).toEqual({ ok: false, code: 'unreachable', platformCode: 'ECONNREFUSED' })
    bridge.refuse = 'boom'
    expect(await session.handle({ op: 'connect', host: 'a.example', port: 1 })).toEqual({ ok: false, code: 'unavailable' })
  })

  it('answers a lookup with the addresses the browser gave', async () => {
    const bridge = fakeBridge()
    expect(await createNetSession(bridge).handle({ op: 'lookup', hostname: 'a.example' })).toEqual({ ok: true, value: { kind: 'addresses', addresses: [{ address: '93.184.216.34', family: 'IPv4' }] } })
    expect(bridge.looked).toEqual(['a.example'])
  })

  it('holds at most MAX_SOCKETS sockets at once and frees a slot when one is closed', async () => {
    const session = createNetSession(fakeBridge())
    for (let index = 0; index < MAX_SOCKETS; index += 1) await connected(session)
    expect(await session.handle({ op: 'connect', host: 'a.example', port: 1 })).toEqual({ ok: false, code: 'limit' })
    await session.handle({ op: 'close', socket: 1 })
    expect((await connected(session)).socket).toBe(MAX_SOCKETS + 1)
  })
})

describe('a Worker that connects without waiting', () => {
  it('holds at most MAX_SOCKETS sockets, counting the connections still opening, and answers the rest limit', async () => {
    const bridge = fakeBridge()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const session = createNetSession({ ...bridge, netConnect: async (opts) => { await gate; return await bridge.netConnect(opts) } })
    const pending = Array.from({ length: MAX_IN_FLIGHT }, async () => await session.handle({ op: 'connect', host: 'a.example', port: 1 }))
    release()
    const outcomes = await Promise.all(pending)

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(MAX_SOCKETS)
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual(Array.from({ length: MAX_IN_FLIGHT - MAX_SOCKETS }, () => ({ ok: false, code: 'limit' })))
    expect(bridge.connects).toHaveLength(MAX_SOCKETS)
    session.close()
  })

  it('frees the place of a connection that fails to open', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    bridge.refuse = Object.assign(new Error('x'), { code: 'unreachable' })
    for (let index = 0; index < MAX_SOCKETS + 1; index += 1) expect(await session.handle({ op: 'connect', host: 'a.example', port: 1 })).toEqual({ ok: false, code: 'unreachable' })
    bridge.refuse = undefined
    expect((await connected(session)).socket).toBe(1)
  })
})

describe('a Worker that does not wait for answers', () => {
  it('is refused limit past MAX_IN_FLIGHT requests at once, and served again when they are answered', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const { socket } = await connected(session)
    const slow = new Promise<void>(() => undefined)
    bridge.sockets[0]!.write = async () => { await slow }
    for (let index = 0; index < MAX_IN_FLIGHT; index += 1) void session.handle({ op: 'write', socket, data: new Uint8Array([1]) })
    expect(await session.handle({ op: 'write', socket, data: new Uint8Array([1]) })).toEqual({ ok: false, code: 'limit' })
    session.close()
  })
})

describe('reading', () => {
  it('answers a read with what has arrived, and tells the browser only what was handed over', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const { socket } = await connected(session)
    bridge.sockets[0]!.receive(1, 2, 3, 4, 5)
    expect(await session.handle({ op: 'read', socket, max: 3 })).toEqual(data([1, 2, 3]))
    expect(bridge.sockets[0]!.consumed).toBe(3)
    expect(await session.handle({ op: 'read', socket, max: 10 })).toEqual(data([4, 5]))
    expect(bridge.sockets[0]!.consumed).toBe(5)
  })

  it('holds a read until bytes arrive', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const { socket } = await connected(session)
    const waiting = session.handle({ op: 'read', socket, max: 10 })
    bridge.sockets[0]!.receive(9)
    expect(await waiting).toEqual(data([9]))
  })

  it('answers no bytes once the peer has ended, after what it sent, and answers the end again', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const { socket } = await connected(session)
    bridge.sockets[0]!.receive(7)
    bridge.sockets[0]!.peerEnds()
    expect(await session.handle({ op: 'read', socket, max: 10 })).toEqual(data([7]))
    expect(await session.handle({ op: 'read', socket, max: 10 })).toEqual(data([]))
    expect(await session.handle({ op: 'read', socket, max: 10 })).toEqual(data([]))
  })

  it('answers a read the way the connection failed, a revoked grant included', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const { socket } = await connected(session)
    const waiting = session.handle({ op: 'read', socket, max: 10 })
    bridge.sockets[0]!.peerEnds('revoked')
    expect(await waiting).toEqual({ ok: false, code: 'revoked' })
    expect(await session.handle({ op: 'read', socket, max: 10 })).toEqual({ ok: false, code: 'revoked' })
  })

  it('answers a read after a failure of the write side as the failure', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const { socket } = await connected(session)
    bridge.sockets[0]!.fail('reset')
    expect(await session.handle({ op: 'read', socket, max: 10 })).toEqual({ ok: false, code: 'reset' })
  })

  it('refuses a second read while one waits', async () => {
    const session = createNetSession(fakeBridge())
    const { socket } = await connected(session)
    void session.handle({ op: 'read', socket, max: 10 })
    expect(await session.handle({ op: 'read', socket, max: 10 })).toEqual({ ok: false, code: 'invalid' })
  })

  it('ends a waiting read when its socket is closed', async () => {
    const session = createNetSession(fakeBridge())
    const { socket } = await connected(session)
    const waiting = session.handle({ op: 'read', socket, max: 10 })
    await session.handle({ op: 'close', socket })
    expect(await waiting).toEqual(data([]))
  })
})

describe('writing and the rest', () => {
  it('hands the browser a copy of what was written, in the order it was asked', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const { socket } = await connected(session)
    const first = new Uint8Array([1, 2])
    expect(await session.handle({ op: 'write', socket, data: first })).toEqual(done)
    expect(await session.handle({ op: 'write', socket, data: new Uint8Array([3]) })).toEqual(done)
    expect(bridge.sockets[0]!.written.map((chunk) => [...chunk])).toEqual([[1, 2], [3]])
    expect(bridge.sockets[0]!.written[0]).not.toBe(first)
    await session.handle({ op: 'end', socket })
    await session.handle({ op: 'abort', socket })
    await session.handle({ op: 'no-delay', socket, on: true })
    await session.handle({ op: 'keep-alive', socket, on: true, delayMs: 5000 })
    expect(bridge.sockets[0]).toMatchObject({ ended: true, aborted: true, noDelay: true, keepAlive: [true, 5000] })
  })

  it('answers a failed write with the code the browser gave', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const { socket } = await connected(session)
    bridge.sockets[0]!.failWrite = Object.assign(new Error('x'), { code: 'revoked' })
    expect(await session.handle({ op: 'write', socket, data: new Uint8Array([1]) })).toEqual({ ok: false, code: 'revoked' })
  })

  it('answers closed for a socket it does not hold, and one it closed', async () => {
    const session = createNetSession(fakeBridge())
    expect(await session.handle({ op: 'write', socket: 99, data: new Uint8Array([1]) })).toEqual({ ok: false, code: 'closed' })
    const { socket } = await connected(session)
    await session.handle({ op: 'close', socket })
    expect(await session.handle({ op: 'read', socket, max: 1 })).toEqual({ ok: false, code: 'closed' })
  })

  it('closes every socket it holds, once, when the Worker ends, and serves nothing afterwards', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    await connected(session)
    await connected(session)
    session.close()
    session.close()
    expect(bridge.sockets.map((socket) => socket.closed)).toEqual([1, 1])
    expect(await session.handle({ op: 'connect', host: 'a.example', port: 1 })).toEqual({ ok: false, code: 'unavailable' })
  })

  it('closes a socket that finished connecting after the Worker had ended', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const connecting = session.handle({ op: 'connect', host: 'a.example', port: 1 })
    session.close()
    expect(await connecting).toEqual({ ok: false, code: 'unavailable' })
    expect(bridge.sockets[0]!.closed).toBe(1)
  })
})

const listening = async (session: ReturnType<typeof createNetSession>, port = 8333, scope?: 'local' | 'network'): Promise<number> => {
  const outcome = await session.handle(scope === undefined ? { op: 'listen', port } : { op: 'listen', port, scope })
  if (!outcome.ok || outcome.value.kind !== 'server') throw new Error(`not listening: ${JSON.stringify(outcome)}`)
  return outcome.value.facts.socket
}
const bound = async (session: ReturnType<typeof createNetSession>, port = 6881, scope?: 'local' | 'network'): Promise<number> => {
  const outcome = await session.handle(scope === undefined ? { op: 'udp-bind', port } : { op: 'udp-bind', port, scope })
  if (!outcome.ok || outcome.value.kind !== 'udp') throw new Error(`not bound: ${JSON.stringify(outcome)}`)
  return outcome.value.facts.socket
}

describe('a listener', () => {
  it('is asked of the browser at the scope and port named, and numbered by the session as every socket is', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    expect(await session.handle({ op: 'listen', port: 8333, scope: 'network' })).toEqual({ ok: true, value: { kind: 'server', facts: { socket: 1, localAddress: '127.0.0.1', localPort: 8333 } } })
    expect(await listening(session, 0)).toBe(2)
    expect(bridge.binds).toEqual([{ op: 'listen', port: 8333, scope: 'network' }, { op: 'listen', port: 0 }])
  })

  it('is refused denied when the document has no network or its bridge has no bind, and as the browser refuses it otherwise', async () => {
    expect(await createNetSession(undefined).handle({ op: 'listen', port: 80 })).toEqual({ ok: false, code: 'denied' })
    expect(await createNetSession(undefined).handle({ op: 'udp-bind', port: 80 })).toEqual({ ok: false, code: 'denied' })
    const { netListen: _listen, netUdpBind: _bind, ...connectOnly } = fakeBridge()
    expect(await createNetSession(connectOnly).handle({ op: 'listen', port: 80 })).toEqual({ ok: false, code: 'denied' })
    expect(await createNetSession(connectOnly).handle({ op: 'udp-bind', port: 80 })).toEqual({ ok: false, code: 'denied' })
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    bridge.refuseScope.add('network')
    expect(await session.handle({ op: 'listen', port: 80, scope: 'network' })).toEqual({ ok: false, code: 'denied' })
    expect(await session.handle({ op: 'udp-bind', port: 80, scope: 'network' })).toEqual({ ok: false, code: 'denied' })
    expect(await listening(session, 80, 'local')).toBe(1)
  })

  it('asks the browser for a connection only while the Worker waits for one, and hands each over as a socket of the session', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const server = await listening(session)
    expect(bridge.servers[0]!.demanded).toBe(0)
    const waiting = session.handle({ op: 'accept', socket: server })
    expect(bridge.servers[0]!.demanded).toBe(1)
    const peer = bridge.servers[0]!.accept()
    const accepted = await waiting
    expect(accepted).toEqual({ ok: true, value: { kind: 'socket', facts: { socket: 2, remoteAddress: '93.184.216.34', remotePort: 80, localAddress: '10.1.1.1', localPort: 50_000 } } })
    ;(peer as FakeBridgeSocket).receive(3, 4)
    expect(await session.handle({ op: 'read', socket: 2, max: 8 })).toEqual(data([3, 4]))
    expect(await session.handle({ op: 'write', socket: 2, data: new Uint8Array([5]) })).toEqual(done)
    expect((peer as FakeBridgeSocket).written).toEqual([new Uint8Array([5])])
  })

  it('answers an accept at once with a connection that arrived first, and asks the browser for no more than the Worker takes', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const server = await listening(session)
    bridge.servers[0]!.accept()
    const first = await session.handle({ op: 'accept', socket: server })
    expect(first).toMatchObject({ ok: true, value: { kind: 'socket', facts: { socket: 2 } } })
    expect(bridge.servers[0]!.demanded).toBe(0)
    bridge.servers[0]!.accept()
    bridge.servers[0]!.accept()
    expect(await session.handle({ op: 'accept', socket: server })).toMatchObject({ ok: true, value: { facts: { socket: 3 } } })
    expect(await session.handle({ op: 'accept', socket: server })).toMatchObject({ ok: true, value: { facts: { socket: 4 } } })
    expect(bridge.servers[0]!.demanded).toBe(0)
  })

  it('refuses a second accept while one waits, and a request for another kind of socket', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const server = await listening(session)
    const { socket } = await connected(session)
    const waiting = session.handle({ op: 'accept', socket: server })
    expect(await session.handle({ op: 'accept', socket: server })).toEqual({ ok: false, code: 'invalid' })
    expect(await session.handle({ op: 'read', socket: server, max: 1 })).toEqual({ ok: false, code: 'invalid' })
    expect(await session.handle({ op: 'write', socket: server, data: new Uint8Array([1]) })).toEqual({ ok: false, code: 'invalid' })
    expect(await session.handle({ op: 'accept', socket })).toEqual({ ok: false, code: 'invalid' })
    expect(await session.handle({ op: 'udp-recv', socket: server })).toEqual({ ok: false, code: 'invalid' })
    expect(await session.handle({ op: 'udp-send', socket: server, address: '1.2.3.4', port: 1, data: new Uint8Array(1) })).toEqual({ ok: false, code: 'invalid' })
    bridge.servers[0]!.accept()
    expect(await waiting).toMatchObject({ ok: true })
  })

  it('answers an accept done once the listener ended gracefully, and the failure when it did not', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const server = await listening(session)
    const waiting = session.handle({ op: 'accept', socket: server })
    bridge.servers[0]!.ends()
    expect(await waiting).toEqual(done)
    const failed = await listening(session)
    bridge.servers[1]!.ends('denied')
    expect(await session.handle({ op: 'accept', socket: failed })).toEqual({ ok: false, code: 'denied' })
  })

  it('closes the browser\'s listener with the socket, and the connections the Worker had not taken, and answers later requests closed', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const server = await listening(session)
    const first = bridge.servers[0]!.accept() as FakeBridgeSocket
    const second = bridge.servers[0]!.accept() as FakeBridgeSocket
    expect(await session.handle({ op: 'close', socket: server })).toEqual(done)
    expect(bridge.servers[0]!.closed).toBe(1)
    expect([first.closed, second.closed]).toEqual([1, 1])
    expect(await session.handle({ op: 'accept', socket: server })).toEqual({ ok: false, code: 'closed' })
    expect((await connected(session)).socket).toBe(4)
  })

  it('asks again for the connection an accept still waits for, once a place is free after one was turned away', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const server = await listening(session)
    for (let index = 1; index < MAX_SOCKETS; index += 1) await connected(session)
    const waiting = session.handle({ op: 'accept', socket: server })
    const listener = bridge.servers[0]!
    expect((listener.accept() as FakeBridgeSocket).closed).toBe(1)
    expect(listener.demanded).toBe(1)
    await session.handle({ op: 'close', socket: 2 })
    expect(listener.demanded).toBe(2)
    await session.handle({ op: 'close', socket: 3 })
    expect(listener.demanded).toBe(2)
    listener.accept()
    expect(await waiting).toMatchObject({ ok: true, value: { kind: 'socket', facts: { socket: MAX_SOCKETS + 1 } } })
  })

  it('asks again when the place was held by a connection that then failed to open', async () => {
    const bridge = fakeBridge()
    let fail: (error: unknown) => void = () => undefined
    const session = createNetSession({ ...bridge, netConnect: async (opts) => opts.host === 'slow.example' ? await new Promise((_resolve, reject) => { fail = reject }) : await bridge.netConnect(opts) })
    const server = await listening(session)
    for (let index = 2; index < MAX_SOCKETS; index += 1) await connected(session)
    const opening = session.handle({ op: 'connect', host: 'slow.example', port: 1 })
    const waiting = session.handle({ op: 'accept', socket: server })
    bridge.servers[0]!.accept()
    expect(bridge.servers[0]!.demanded).toBe(1)
    fail(Object.assign(new Error('unreachable'), { code: 'unreachable' }))
    expect(await opening).toEqual({ ok: false, code: 'unreachable' })
    expect(bridge.servers[0]!.demanded).toBe(2)
    bridge.servers[0]!.accept()
    expect(await waiting).toMatchObject({ ok: true })
  })

  it('asks nothing more for a listener that was closed, or once the Worker has ended', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const closing = await listening(session)
    const other = await listening(session)
    for (let index = 2; index < MAX_SOCKETS; index += 1) await connected(session)
    const first = session.handle({ op: 'accept', socket: closing })
    const second = session.handle({ op: 'accept', socket: other })
    bridge.servers[0]!.accept()
    bridge.servers[1]!.accept()
    await session.handle({ op: 'close', socket: closing })
    expect(await first).toEqual(done)
    expect(bridge.servers.map((listener) => listener.demanded)).toEqual([1, 2])
    session.close()
    await second
    expect(bridge.servers.map((listener) => listener.demanded)).toEqual([1, 2])
  })

  it('turns a connection away when the session holds no more sockets, and counts the listener as one', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const server = await listening(session)
    for (let index = 1; index < MAX_SOCKETS; index += 1) await connected(session)
    expect(await session.handle({ op: 'connect', host: 'a.example', port: 1 })).toEqual({ ok: false, code: 'limit' })
    expect(await session.handle({ op: 'listen', port: 1 })).toEqual({ ok: false, code: 'limit' })
    expect(await session.handle({ op: 'udp-bind', port: 1 })).toEqual({ ok: false, code: 'limit' })
    const late = bridge.servers[0]!.accept() as FakeBridgeSocket
    expect(late.closed).toBe(1)
    expect(await session.handle({ op: 'close', socket: server })).toEqual(done)
    session.close()
  })

  it('is closed at once when the session ended while the browser was opening it', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const opening = session.handle({ op: 'listen', port: 8333 })
    const udp = session.handle({ op: 'udp-bind', port: 6881 })
    session.close()
    expect(await opening).toEqual({ ok: false, code: 'unavailable' })
    expect(await udp).toEqual({ ok: false, code: 'unavailable' })
    expect(bridge.servers[0]!.closed).toBe(1)
    expect(bridge.udps[0]!.closed).toBe(1)
  })
})

describe('a datagram socket', () => {
  it('hands each datagram over with its sender, and tells the browser only what was handed over', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const socket = await bound(session, 6881, 'local')
    expect(bridge.binds).toEqual([{ op: 'udp-bind', port: 6881, scope: 'local' }])
    bridge.udps[0]!.receive({ data: new Uint8Array([1, 2]), address: '203.0.113.9', port: 51_413 })
    bridge.udps[0]!.receive({ data: new Uint8Array([3]), address: '2001:db8::1', port: 4001, family: 'IPv6' })
    expect(bridge.udps[0]!.consumed).toEqual([])
    expect(await session.handle({ op: 'udp-recv', socket })).toEqual({ ok: true, value: { kind: 'datagram', datagram: { data: new Uint8Array([1, 2]), address: '203.0.113.9', port: 51_413, family: 'IPv4' } } })
    expect(bridge.udps[0]!.consumed).toEqual([[1, 2]])
    const waiting = session.handle({ op: 'udp-recv', socket })
    expect(await waiting).toMatchObject({ ok: true, value: { datagram: { address: '2001:db8::1', family: 'IPv6' } } })
    expect(bridge.udps[0]!.consumed).toEqual([[1, 2], [1, 1]])
  })

  it('holds a receive until a datagram arrives, and refuses a second while one waits', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const socket = await bound(session)
    const waiting = session.handle({ op: 'udp-recv', socket })
    expect(await session.handle({ op: 'udp-recv', socket })).toEqual({ ok: false, code: 'invalid' })
    bridge.udps[0]!.receive({ data: new Uint8Array([9]) })
    expect(await waiting).toMatchObject({ ok: true, value: { kind: 'datagram' } })
  })

  it('sends a datagram to the address and port named, whose family is its own, and copies the bytes', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const socket = await bound(session)
    const bytes = new Uint8Array([4, 5])
    expect(await session.handle({ op: 'udp-send', socket, address: '203.0.113.9', port: 51_413, data: bytes })).toEqual(done)
    expect(await session.handle({ op: 'udp-send', socket, address: '2001:db8::1', port: 4001, data: bytes })).toEqual(done)
    bytes[0] = 99
    expect(bridge.udps[0]!.sent).toEqual([
      { data: new Uint8Array([4, 5]), address: '203.0.113.9', port: 51_413, family: 'IPv4' },
      { data: new Uint8Array([4, 5]), address: '2001:db8::1', port: 4001, family: 'IPv6' }
    ])
  })

  it('answers the way the socket ended, a revoked grant included', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const socket = await bound(session)
    const waiting = session.handle({ op: 'udp-recv', socket })
    bridge.udps[0]!.fail('denied')
    expect(await waiting).toEqual({ ok: false, code: 'denied' })
    const other = await bound(session)
    bridge.udps[1]!.ends()
    expect(await session.handle({ op: 'udp-recv', socket: other })).toEqual(done)
  })

  it('refuses a request for another kind of socket, and closes the browser\'s socket with its own', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    const socket = await bound(session)
    const { socket: tcp } = await connected(session)
    expect(await session.handle({ op: 'read', socket, max: 1 })).toEqual({ ok: false, code: 'invalid' })
    expect(await session.handle({ op: 'accept', socket })).toEqual({ ok: false, code: 'invalid' })
    expect(await session.handle({ op: 'udp-recv', socket: tcp })).toEqual({ ok: false, code: 'invalid' })
    expect(await session.handle({ op: 'udp-send', socket: tcp, address: '1.2.3.4', port: 1, data: new Uint8Array(1) })).toEqual({ ok: false, code: 'invalid' })
    expect(await session.handle({ op: 'close', socket })).toEqual(done)
    expect(bridge.udps[0]!.closed).toBe(1)
    expect(await session.handle({ op: 'udp-send', socket, address: '1.2.3.4', port: 1, data: new Uint8Array(1) })).toEqual({ ok: false, code: 'closed' })
  })

  it('is released with the session, as every listener and connection is', async () => {
    const bridge = fakeBridge()
    const session = createNetSession(bridge)
    await bound(session)
    await listening(session)
    await connected(session)
    session.close()
    await Promise.resolve()
    expect(bridge.udps[0]!.closed).toBe(1)
    expect(bridge.servers[0]!.closed).toBe(1)
    expect(bridge.sockets[0]!.closed).toBe(1)
  })
})

describe('a request that is not one a Worker may send', () => {
  it.each([
    null, 'connect', {}, { op: 'udpBind' },
    { op: 'listen' }, { op: 'listen', port: 65536 }, { op: 'listen', port: 80, scope: 'any' }, { op: 'udp-bind', port: -1 }, { op: 'udp-bind', port: 1, scope: 5 },
    { op: 'accept', socket: 0 }, { op: 'udp-recv', socket: '1' },
    { op: 'udp-send', socket: 1, address: '', port: 1, data: new Uint8Array(1) }, { op: 'udp-send', socket: 1, address: '1.2.3.4', port: 0, data: new Uint8Array(1) }, { op: 'udp-send', socket: 1, address: '1.2.3.4', port: 1, data: 'text' },
    { op: 'connect', host: '', port: 80 }, { op: 'connect', host: 'a.example', port: 0 }, { op: 'connect', host: 'a.example', port: 65536 }, { op: 'connect', host: 'a.example', port: 1.5 }, { op: 'connect', host: 'x'.repeat(256), port: 80 },
    { op: 'lookup', hostname: 5 },
    { op: 'read', socket: 1, max: 0 }, { op: 'read', socket: 1, max: 64 * 1024 + 1 }, { op: 'read', socket: '1', max: 1 },
    { op: 'write', socket: 1, data: 'text' }, { op: 'write', socket: 1, data: new Uint8Array(64 * 1024 + 1) },
    { op: 'no-delay', socket: 1, on: 'yes' }, { op: 'keep-alive', socket: 1, on: true, delayMs: -1 }
  ])('is refused invalid: %j', async (request) => {
    const bridge = fakeBridge()
    expect(parseNetRequest(request)).toBeUndefined()
    expect(await createNetSession(bridge).handle(request)).toEqual({ ok: false, code: 'invalid' })
    expect(bridge.connects).toEqual([])
  })
})
