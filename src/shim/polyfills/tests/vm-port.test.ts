// `worker_threads.moveMessagePortToContext`, against Node's own: every case runs the same function on the local
// `node:worker_threads` and `node:vm` and on the shim's, and the two answers must read alike. What a page cannot do as Node
// does (a context here is a scope in the page's realm, so nothing is re-created in another one) is asserted one case at a
// time at the end. Node's port after a move is a bare native port: `onmessage` and `start()`, no `on`.

import esbuild from 'esbuild'
import nodeVm from 'node:vm'
import nodeWt from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'
import * as shimVm from '../vm.js'
import * as shimWt from '../worker-threads.js'

type Vm = typeof nodeVm
type Wt = typeof nodeWt
interface Kit { readonly vm: Vm, readonly wt: Wt, readonly shim: boolean }
interface Closable { close: () => void }

const shim: Kit = { vm: shimVm as unknown as Vm, wt: shimWt as unknown as Wt, shim: true }
const node: Kit = { vm: nodeVm, wt: nodeWt, shim: false }

/** What a case produced, as one string: its value, or the error it threw with its class, code and message. */
async function show (fn: (kit: Kit) => unknown, kit: Kit): Promise<string> {
  try {
    const value = await fn(kit)
    return typeof value === 'string' ? value : inspect(value, { depth: 4 })
  } catch (error) {
    const thrown = error as { constructor: { name: string }, code?: string, message: string }
    return `THROW ${thrown.constructor.name} ${thrown.code === undefined ? '' : `[${thrown.code}] `}${thrown.message}`
  }
}

const opened: Closable[] = []

/** A port the case made, closed when it ends so none keeps the test process alive. */
function track<T extends Closable> (port: T): T {
  opened.push(port)
  return port
}

afterEach(() => {
  for (const port of opened.splice(0)) {
    try { port.close() } catch { /* closed already */ }
  }
})

function same (label: string, fn: (kit: Kit) => unknown): void {
  it(label, async () => {
    expect(await show(fn, shim)).toBe(await show(fn, node))
  })
}

const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** The two ends of a channel, the first moved into a fresh context; the result is the port Node documents. */
interface Moved { readonly result: any, readonly peer: any, readonly original: any, readonly context: object }
function moved (kit: Kit, context: object = kit.vm.createContext({})): Moved {
  const { port1, port2 } = new kit.wt.MessageChannel()
  track(port1)
  track(port2)
  const result = kit.wt.moveMessagePortToContext(port1, context)
  track(result as unknown as Closable)
  return { result, peer: port2, original: port1, context }
}

function call (kit: Kit, ...args: unknown[]): unknown {
  return (kit.wt.moveMessagePortToContext as (...rest: unknown[]) => unknown)(...args)
}

describe('moveMessagePortToContext arguments', () => {
  same('a port that is not a port, with a context that is one', (kit) => [undefined, 1, {}, null, 'port', { port1: 1 }].map((port) => {
    try { return call(kit, port, kit.vm.createContext({})) } catch (error) { return `${(error as Error).constructor.name} ${(error as { code: string }).code} ${(error as Error).message}` }
  }))
  same('no arguments, and a port that is no port with no context', (kit) => [
    (() => { try { return call(kit) } catch (error) { return (error as Error).message } })(),
    (() => { try { return call(kit, {}, {}) } catch (error) { return (error as Error).message } })()
  ])
  same('a context that is not a context, with a port', (kit) => [undefined, {}, 1, null, globalThis, 'ab', () => 1].map((context) => {
    const { port1 } = new kit.wt.MessageChannel()
    track(port1)
    try { return call(kit, port1, context) } catch (error) { return `${(error as Error).constructor.name} ${(error as { code: string }).code} ${(error as Error).message}` }
  }))
  same('a port that was closed, at once and a moment after', async (kit) => {
    const seen: string[] = []
    for (const delay of [0, 30]) {
      const { port1 } = new kit.wt.MessageChannel()
      port1.close()
      if (delay > 0) await wait(delay)
      try { call(kit, port1, kit.vm.createContext({})) } catch (error) { seen.push(`${(error as Error).constructor.name} ${(error as { code: string }).code} ${(error as Error).message}`) }
    }
    return seen
  })
  same('a context made with DONT_CONTEXTIFY, a frozen one, and one two ports share', (kit) => [
    kit.vm.createContext(kit.vm.constants.DONT_CONTEXTIFY as never),
    kit.vm.createContext(Object.freeze({})),
    kit.vm.createContext({})
  ].map((context) => typeof moved(kit, context).result))
  same('its length and name, and its place in the module', (kit) => [kit.wt.moveMessagePortToContext.length, kit.wt.moveMessagePortToContext.name, Object.keys(kit.shim ? (kit.wt as unknown as { default: object }).default : kit.wt).includes('moveMessagePortToContext')])
})

describe('the port moveMessagePortToContext returns', () => {
  same('is a bare port of the class MessagePort over a handle: its own members, and none of an emitter\'s or a target\'s', (kit) => {
    const { result } = moved(kit)
    const proto = Object.getPrototypeOf(result)
    const handle = Object.getPrototypeOf(proto)
    return {
      type: typeof result,
      own: Object.getOwnPropertyNames(result),
      port: [proto.constructor.name, Object.getOwnPropertyNames(proto).sort()],
      handle: [handle.constructor.name, Object.getOwnPropertyNames(handle).sort()],
      absent: ['on', 'once', 'emit', 'addEventListener', 'removeEventListener', 'onmessage', 'onmessageerror', 'dispatchEvent', 'off'].map((name) => typeof result[name]),
      present: ['postMessage', 'start', 'close', 'ref', 'unref', 'hasRef'].map((name) => typeof result[name]),
      text: [inspect(result), Object.prototype.toString.call(result), String(result)],
      isPort: result instanceof kit.wt.MessagePort
    }
  })
  same('is a new object each time, and the port it was made from is not it', (kit) => {
    const { result, original } = moved(kit)
    return [result === original, typeof original.on, original instanceof kit.wt.MessagePort]
  })
  same('cannot be constructed or called from script, with anything or nothing, nor extended', (kit) => {
    const { result } = moved(kit)
    const attempt = (make: () => unknown): string => { try { return typeof make() } catch (error) { return `${(error as Error).constructor.name} ${(error as { code: string }).code} ${(error as Error).message}` } }
    const Ctor = result.constructor
    return [
      attempt(() => new Ctor()),
      attempt(() => new Ctor({})),
      attempt(() => new Ctor({ takeMessage: () => ({ message: 'forged' }), detach: () => undefined, rawPort: () => undefined })),
      attempt(() => Ctor()),
      attempt(() => Ctor.call({})),
      attempt(() => { class Derived extends Ctor {} return new Derived() }),
      [Ctor.name, Ctor.length, Object.getPrototypeOf(result) === Ctor.prototype, result instanceof Ctor, Ctor.prototype.constructor === Ctor]
    ]
  })
  same('is not made by an object that only has its prototype: no method answers it, and no function takes it for a port', (kit) => {
    const { result } = moved(kit)
    const forged = Object.create(Object.getPrototypeOf(result)) as any
    const other = new kit.wt.MessageChannel()
    track(other.port1)
    track(other.port2)
    const attempt = (make: () => unknown): string => { try { return String(make()) } catch (error) { return `${(error as Error).constructor.name} ${(error as { code: string }).code} ${(error as Error).message}` } }
    return [
      ['postMessage', 'start', 'close', 'ref', 'unref', 'hasRef'].map((name) => attempt(() => forged[name](1))),
      attempt(() => kit.wt.receiveMessageOnPort(forged)),
      attempt(() => call(kit, forged, kit.vm.createContext({}))),
      attempt(() => other.port1.postMessage('x', [forged]))
    ]
  })
  same('answers ref, unref and close with nothing, and hasRef with whether it holds the process', (kit) => {
    const { result } = moved(kit)
    const first = result.hasRef()
    return [first, result.ref(), result.unref(), result.hasRef(), result.ref(), result.hasRef(), result.close(), result.hasRef()]
  })
})

describe('delivery to the port of a context', () => {
  /** What each message that reaches `onmessage` of the moved port reads as, after `count` messages or `ms` milliseconds. */
  async function received (kit: Kit, post: (peer: any) => void, project: (event: any, port: any) => unknown, options: { start?: boolean, count?: number } = {}): Promise<unknown[]> {
    const { result, peer } = moved(kit)
    const seen: unknown[] = []
    result.onmessage = function (this: unknown, event: unknown) { seen.push(project.call(this, event, result)) }
    if (options.start !== false) result.start()
    post(peer)
    for (let waited = 0; waited < 100 && seen.length < (options.count ?? 1); waited += 5) await wait(5)
    await wait(10)
    return seen
  }

  same('does not start on an assignment to onmessage, and starts on start()', async (kit) => {
    const { result, peer } = moved(kit)
    const seen: unknown[] = []
    result.onmessage = (event: { data: unknown }) => seen.push(event.data)
    peer.postMessage('a')
    await wait(40)
    const before = [...seen]
    result.start()
    await wait(40)
    return [before, seen]
  })
  same('calls onmessage with the port as this and an event of four own fields', async (kit) => received(kit, (peer) => { peer.postMessage({ a: 1 }) }, function (this: unknown, event, port) {
    return { keys: Object.keys(event), type: event.type, target: event.target === port, thisIsPort: this === port, ports: event.ports.length, name: event.constructor.name, data: event.data }
  }))
  same('delivers a string, a number, null and undefined, in the order they were posted', async (kit) => received(kit, (peer) => { for (const value of ['s', 1, null, undefined]) peer.postMessage(value) }, (event) => event.data, { count: 4 }))
  same('delivers the values the structured clone carries, as the values they are', async (kit) => received(kit, (peer) => {
    peer.postMessage({ a: [1, 2], m: new Map([[1, 2]]), s: new Set(['x']), d: new Date(0), e: new RangeError('boom'), u: new Uint8Array([1, 2]), f: new Float32Array([1.5]), n: 12n, r: /x/g, nested: { deep: { deeper: [1] } } })
  }, (event) => {
    const { a, m, s, d, e, u, f, n, r, nested } = event.data
    return { a, m: [...m], s: [...s], d: d.getTime(), e: [e.name, e.message], u: [...u], uName: u.constructor.name, f: [...f], n, r: String(r), nested }
  }))
  same('delivers a Buffer as the Uint8Array it clones to', async (kit) => received(kit, (peer) => { peer.postMessage(Buffer.from('ab')) }, (event) => [event.data.constructor.name, [...event.data]]))
  same('delivers a class instance as a plain object', async (kit) => received(kit, (peer) => {
    class Point { x = 1 }
    peer.postMessage(new Point())
  }, (event) => [event.data.constructor.name, event.data]))
  same('delivers a port that rides in the data as a port of the context, and lists it in ports', async (kit) => {
    const inner = new kit.wt.MessageChannel()
    track(inner.port1)
    track(inner.port2)
    return await received(kit, (peer) => { peer.postMessage({ p: inner.port1 }, [inner.port1]) }, (event) => {
      const port = event.data.p
      return [event.ports.length, typeof port, port.constructor.name, event.ports[0] === port, typeof port.on, typeof port.postMessage, Array.isArray(event.ports)]
    })
  })
  same('delivers a port that is the whole message', async (kit) => {
    const inner = new kit.wt.MessageChannel()
    track(inner.port1)
    track(inner.port2)
    return await received(kit, (peer) => { peer.postMessage(inner.port1, [inner.port1]) }, (event) => [event.ports.length, event.data === event.ports[0], typeof event.data.on, event.data.constructor.name])
  })
  /** What the context's code sees of each port a message carries: its kind, where `ports` lists it, and that it is a bare port. */
  const seenPort = (event: any, port: any): unknown => [typeof port, port.constructor.name, event.ports.indexOf(port), typeof port.on, typeof port.postMessage, typeof port.hasRef]
  /** A message holding `count` ports at the places `build` puts them, every one of them named in the transfer list (`ports` then lists them all, in Node, whether or not the data holds them). */
  async function deepPorts (kit: Kit, count: number, build: (ports: any[]) => unknown, project: (event: any) => unknown): Promise<unknown[]> {
    const inner = Array.from({ length: count }, () => new kit.wt.MessageChannel())
    for (const channel of inner) { track(channel.port1); track(channel.port2) }
    const ports = inner.map((channel) => channel.port1)
    return await received(kit, (peer) => { peer.postMessage(build(ports), ports) }, project)
  }
  same('delivers a port deeper than one level as a port of the context, and lists it in ports', async (kit) => deepPorts(kit, 1, ([a]) => ({ a: { b: { p: a } } }), (event) => [event.ports.length, seenPort(event, event.data.a.b.p), event.data.a.b.p === event.ports[0]]))
  same('delivers a port in an array, a Map and a Set as a port of the context', async (kit) => deepPorts(kit, 2, ([a, b]) => ({ list: [a], map: new Map([['k', b]]), set: new Set([a]) }), (event) => [
    event.ports.length,
    seenPort(event, event.data.list[0]),
    seenPort(event, event.data.map.get('k')),
    seenPort(event, [...event.data.set][0]),
    event.data.list[0] === [...event.data.set][0]
  ]))
  same('delivers one port for a channel the message holds twice, and two for two', async (kit) => deepPorts(kit, 2, ([a, b]) => ({ first: a, again: [a], other: { b } }), (event) => [
    event.ports.length,
    event.data.first === event.data.again[0],
    event.data.first === event.data.other.b,
    event.ports.map((port: unknown) => [event.data.first, event.data.other.b].indexOf(port))
  ]))
  same('keeps a message with no port as the clone it is', async (kit) => received(kit, (peer) => { peer.postMessage({ a: { b: [1, { c: new Map([[1, new Set([2])]]) }] } }) }, (event) => [event.ports.length, event.data]))
  same('keeps the order of many messages, one to a task', async (kit) => received(kit, (peer) => { for (let index = 0; index < 5; index++) peer.postMessage(index) }, (event) => event.data, { count: 5 }))
  same('drops a message when onmessage is not a function, and delivers the next once it is', async (kit) => {
    const { result, peer } = moved(kit)
    result.onmessage = 5
    result.start()
    peer.postMessage('a')
    await wait(30)
    const left = (kit.wt.receiveMessageOnPort as (port: unknown) => unknown)(result)
    const seen: unknown[] = []
    result.onmessage = (event: { data: unknown }) => seen.push(event.data)
    peer.postMessage('b')
    await wait(30)
    return [left, seen]
  })
  same('delivers once however often start() is called', async (kit) => {
    const { result, peer } = moved(kit)
    const seen: unknown[] = []
    result.onmessage = (event: { data: unknown }) => seen.push(event.data)
    result.start()
    result.start()
    peer.postMessage('a')
    await wait(40)
    return seen
  })
  same('delivers what was posted before the move, then what comes after', async (kit) => {
    const { port1, port2 } = new kit.wt.MessageChannel()
    track(port1)
    track(port2)
    port2.postMessage('early')
    const result = kit.wt.moveMessagePortToContext(port1, kit.vm.createContext({})) as any
    track(result)
    const seen: unknown[] = []
    result.onmessage = (event: { data: unknown }) => seen.push(event.data)
    result.start()
    port2.postMessage('late')
    await wait(50)
    return seen
  })
  same('delivers what reached the port before its other end closed, moved at once and started 50 ms later', async (kit) => {
    const { port1, port2 } = new kit.wt.MessageChannel()
    track(port1)
    track(port2)
    port2.postMessage('a')
    port2.close()
    const result = kit.wt.moveMessagePortToContext(port1, kit.vm.createContext({})) as any
    track(result)
    const got: unknown[] = []
    result.onmessage = (event: { data: unknown }) => got.push(event.data)
    await wait(50)
    result.start()
    await wait(50)
    return { got, after: kit.wt.receiveMessageOnPort(result as never) }
  })
  same('moves a port whose other end closed with a message unread, and reads it', async (kit) => {
    const { port1, port2 } = new kit.wt.MessageChannel()
    track(port1)
    track(port2)
    port2.postMessage('a')
    port2.close()
    await wait(50)
    const result = kit.wt.moveMessagePortToContext(port1, kit.vm.createContext({})) as any
    track(result)
    return [kit.wt.receiveMessageOnPort(result as never), kit.wt.receiveMessageOnPort(result as never)]
  })
  same('delivers to two ports of one context, each its own', async (kit) => {
    const context = kit.vm.createContext({})
    const first = moved(kit, context)
    const second = moved(kit, context)
    const seen: unknown[] = []
    first.result.onmessage = (event: { data: unknown }) => seen.push(['first', event.data])
    second.result.onmessage = (event: { data: unknown }) => seen.push(['second', event.data])
    first.result.start()
    second.result.start()
    first.peer.postMessage(1)
    second.peer.postMessage(2)
    await wait(50)
    return seen.sort()
  })
  same('answers a message with a message through the same port', async (kit) => {
    const { result, peer } = moved(kit)
    result.onmessage = (event: { data: number }) => result.postMessage(event.data + 1)
    result.start()
    return await new Promise((resolve) => { peer.on('message', resolve); peer.postMessage(41) })
  })
  same('delivers what a port that closes had sent before it did', async (kit) => {
    const { result, peer } = moved(kit)
    const seen: unknown[] = []
    result.onmessage = (event: { data: unknown }) => seen.push(event.data)
    result.start()
    peer.postMessage('last')
    peer.close()
    await wait(50)
    return seen
  })
  same('is read by receiveMessageOnPort, what was sent before and after the move, once each', (kit) => {
    const { port1, port2 } = new kit.wt.MessageChannel()
    track(port1)
    track(port2)
    port2.postMessage({ early: 1 })
    const result = kit.wt.moveMessagePortToContext(port1, kit.vm.createContext({})) as unknown
    track(result as Closable)
    port2.postMessage({ late: 2 })
    return [kit.wt.receiveMessageOnPort(result as never), kit.wt.receiveMessageOnPort(result as never), kit.wt.receiveMessageOnPort(result as never)]
  })
})

describe('sending from the port of a context', () => {
  same('reaches the other end as a message there, at once for receiveMessageOnPort', (kit) => {
    const { result, peer } = moved(kit)
    result.postMessage({ k: 1 })
    return kit.wt.receiveMessageOnPort(peer)
  })
  same('reaches the other end as an event, as the object it was', async (kit) => {
    const { result, peer } = moved(kit)
    const sent = await new Promise<unknown>((resolve) => { peer.on('message', resolve); result.postMessage({ k: [1, { z: new Map([[1, 2]]) }] }) })
    return sent
  })
  same('takes an object made in the context', async (kit) => {
    const { result, peer, context } = moved(kit)
    return await new Promise<unknown>((resolve) => { peer.on('message', resolve); result.postMessage(kit.vm.runInContext('({ x: [1], y: { z: 2 } })', context)) })
  })
  same('transfers an ArrayBuffer named in a list, and one named in the transfer option', async (kit) => {
    const { result, peer } = moved(kit)
    const seen: unknown[] = []
    peer.on('message', (value: ArrayBuffer) => seen.push(value.byteLength))
    const first = new ArrayBuffer(4)
    const second = new ArrayBuffer(6)
    result.postMessage(first, [first])
    result.postMessage(second, { transfer: [second] })
    await wait(40)
    return [seen, first.byteLength, second.byteLength]
  })
  same('copies an ArrayBuffer that is not named', (kit) => {
    const { result } = moved(kit)
    const buffer = new ArrayBuffer(4)
    result.postMessage(buffer)
    return buffer.byteLength
  })
  same('refuses a call with no arguments, and a value that cannot be cloned', (kit) => {
    const { result } = moved(kit)
    return [
      (() => { try { result.postMessage(); return 'no throw' } catch (error) { return `${(error as Error).constructor.name} ${(error as { code: unknown }).code} ${(error as Error).message}` } })(),
      (() => { try { result.postMessage(() => 1); return 'no throw' } catch (error) { return `${(error as Error).name} ${(error as { code: unknown }).code} ${(error as Error).message}` } })()
    ]
  })
  same('carries a port named in the transfer list to the other end as an ordinary port', async (kit) => {
    const { result, peer } = moved(kit)
    const inner = new kit.wt.MessageChannel()
    track(inner.port1)
    track(inner.port2)
    return await new Promise<unknown>((resolve) => {
      peer.on('message', (value: { p: any }) => resolve([typeof value.p, value.p.constructor.name, typeof value.p.on]))
      result.postMessage({ p: inner.port1 }, [inner.port1])
    })
  })
  same('refuses a port of a context in the value of a message that does not name it in the transfer list', (kit) => {
    const first = moved(kit)
    const second = moved(kit)
    try { first.result.postMessage({ port: second.result }); return 'no throw' } catch (error) { return `${(error as Error).name} ${(error as { code: unknown }).code} ${(error as Error).message}` }
  })
  same('closes the other end when it closes', async (kit) => {
    const { result, peer } = moved(kit)
    return await new Promise<unknown>((resolve) => { peer.on('close', () => resolve('peer closed')); result.close() })
  })
  same('does not throw when it posts after it closed', (kit) => {
    const { result } = moved(kit)
    result.close()
    result.postMessage(1)
    return 'no throw'
  })
})

describe('the port a port was moved from', () => {
  same('sends nothing, and the port it was moved to still hears the other end', async (kit) => {
    const { result, peer, original } = moved(kit)
    const seen: unknown[] = []
    peer.on('message', (value: unknown) => seen.push(['peer', value]))
    original.postMessage('from the old port')
    result.onmessage = (event: { data: unknown }) => seen.push(['result', event.data])
    result.start()
    original.on('message', (value: unknown) => seen.push(['old', value]))
    peer.postMessage('hello')
    await wait(50)
    return seen
  })
  same('is not closed by closing it, and closes nothing of the other end', async (kit) => {
    const { peer, original } = moved(kit)
    const seen: string[] = []
    peer.on('close', () => seen.push('peer closed'))
    original.close()
    await wait(50)
    return seen
  })
  same('holds no reference', (kit) => {
    const { original } = moved(kit)
    return original.hasRef()
  })
  same('may be moved again and gives a port that hears nothing and sends nothing, while the first still works', async (kit) => {
    const { result, peer, original, context } = moved(kit)
    const again = kit.wt.moveMessagePortToContext(original, context) as any
    track(again)
    const seen: unknown[] = []
    peer.on('message', (value: unknown) => seen.push(['peer', value]))
    peer.on('close', () => seen.push('peer closed'))
    result.onmessage = (event: { data: unknown }) => seen.push(['first', event.data])
    again.onmessage = (event: { data: unknown }) => seen.push(['second', event.data])
    result.start()
    again.start()
    peer.postMessage('x')
    again.postMessage('from the second')
    again.close()
    await wait(60)
    return [seen, again === result]
  })
  same('is replaced when the port of a context is moved: the new port works, the old one hears nothing', async (kit) => {
    const { result, peer, context } = moved(kit)
    const second = kit.wt.moveMessagePortToContext(result, context) as any
    track(second)
    const seen: unknown[] = []
    result.onmessage = (event: { data: unknown }) => seen.push(['old', event.data])
    second.onmessage = (event: { data: unknown }) => seen.push(['new', event.data])
    result.start()
    second.start()
    peer.postMessage('x')
    await wait(60)
    return [seen, result.hasRef(), second.hasRef(), second === result]
  })
  same('can be named in a transfer list, as a port', async (kit) => {
    const { result } = moved(kit)
    const other = new kit.wt.MessageChannel()
    track(other.port1)
    track(other.port2)
    try { other.port1.postMessage(result, [result as never]); return 'ok' } catch (error) { return `${(error as Error).name} ${(error as Error).message}` }
  })
})

describe('a port that left in a transfer list', () => {
  /** What moving `port` into a fresh context answers: the port's kind, or the error. */
  function tryMove (kit: Kit, port: unknown): string {
    try { return typeof call(kit, port, kit.vm.createContext({})) } catch (error) { return `${(error as Error).constructor.name} ${(error as { code: string }).code} ${(error as Error).message}` }
  }
  same('cannot be moved: it is closed, whether the value carried it or only the list named it', (kit) => {
    const carried = new kit.wt.MessageChannel()
    const named = new kit.wt.MessageChannel()
    const other = new kit.wt.MessageChannel()
    for (const port of [carried.port1, carried.port2, named.port1, named.port2, other.port1, other.port2]) track(port)
    other.port1.postMessage({ p: carried.port1 }, [carried.port1])
    other.port1.postMessage('x', [named.port1])
    return [tryMove(kit, carried.port1), tryMove(kit, named.port1)]
  })
  same('can still be moved when the post that named it threw', (kit) => {
    const { port1, port2 } = new kit.wt.MessageChannel()
    track(port1)
    track(port2)
    try { port2.postMessage(() => 1, [port1]) } catch { /* DataCloneError: nothing was transferred */ }
    return tryMove(kit, port1)
  })
  same('is refused when it is a port of a context that was transferred, as the first move gave it', (kit) => {
    const { result } = moved(kit)
    const other = new kit.wt.MessageChannel()
    track(other.port1)
    track(other.port2)
    other.port1.postMessage(result, [result as never])
    return tryMove(kit, result)
  })
  same('is refused when a message through a port of a context carried it away', (kit) => {
    const { result } = moved(kit)
    const inner = new kit.wt.MessageChannel()
    track(inner.port1)
    track(inner.port2)
    result.postMessage({ p: inner.port1 }, [inner.port1])
    return tryMove(kit, inner.port1)
  })
})

describe('what moveMessagePortToContext cannot do as Node does', () => {
  it('delivers what the page clones, with the page\'s prototypes, where Node re-creates the data in the context\'s own realm', async () => {
    const check = async (kit: Kit): Promise<unknown> => {
      const { result, peer, context } = moved(kit)
      return await new Promise((resolve) => {
        result.onmessage = (event: { data: { a: unknown[] } }) => resolve([
          Object.getPrototypeOf(event.data) === Object.prototype,
          event.data.a instanceof Array,
          kit.vm.runInContext('(v) => Object.getPrototypeOf(v) === Object.prototype', context)(event.data)
        ])
        result.start()
        peer.postMessage({ a: [1] })
      })
    }
    expect(await check(node)).toEqual([false, false, true])
    expect(await check(shim)).toEqual([true, true, true])
  })

  it('does not list a port named only in the transfer list, with no place in the data, in ports', async () => {
    const check = async (kit: Kit): Promise<unknown> => {
      const { result, peer } = moved(kit)
      const inner = new kit.wt.MessageChannel()
      track(inner.port1)
      track(inner.port2)
      return await new Promise((resolve) => {
        result.onmessage = (event: { data: unknown, ports: unknown[] }) => resolve([event.data, event.ports.length])
        result.start()
        peer.postMessage('x', [inner.port1])
      })
    }
    expect(await check(node)).toEqual(['x', 1])
    expect(await check(shim)).toEqual(['x', 0])
  })

  it('has no AsyncWrap above the handle in its chain of prototypes, as Node\'s native port has', () => {
    const names = (kit: Kit): string[] => {
      const names: string[] = []
      for (let proto = Object.getPrototypeOf(moved(kit).result); proto !== null; proto = Object.getPrototypeOf(proto)) names.push(proto.constructor.name)
      return names
    }
    expect(names(node)).toEqual(['MessagePort', 'HandleWrap', 'AsyncWrap', 'Object'])
    expect(names(shim)).toEqual(['MessagePort', 'HandleWrap', 'Object'])
  })

  it('reads nothing on the port it was moved from, where Node\'s own call on it crashes the process', () => {
    const { original, peer } = moved(shim)
    peer.postMessage('x')
    expect((shim.wt.receiveMessageOnPort as (port: unknown) => unknown)(original)).toBeUndefined()
  })
})

describe('the names moveMessagePortToContext keeps', () => {
  const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
  const RESULT = '__orivonMovePortNames'

  async function bundled (minify: boolean): Promise<Record<string, unknown>> {
    const built = await esbuild.build({
      stdin: {
        contents: `
          import * as wt from 'worker_threads'
          import * as vm from 'vm'
          const { port1, port2 } = new wt.MessageChannel()
          const moved = wt.moveMessagePortToContext(port1, vm.createContext({}))
          globalThis.${RESULT} = new Promise((resolve) => {
            moved.onmessage = (event) => {
              const handle = Object.getPrototypeOf(Object.getPrototypeOf(moved))
              resolve({
                fn: wt.moveMessagePortToContext.name,
                port: moved.constructor.name,
                handle: handle.constructor.name,
                event: event.constructor.name,
                inspected: String(Object.prototype.toString.call(moved))
              })
              moved.close()
              port2.close()
            }
            moved.start()
            port2.postMessage(1)
          })
        `,
        resolveDir: REPO_ROOT,
        sourcefile: 'move-port-names-entry.js',
        loader: 'js'
      },
      bundle: true,
      platform: 'browser',
      format: 'iife',
      write: false,
      minify,
      plugins: [orivonShimPlugin()],
      logLevel: 'silent'
    })
    const text = built.outputFiles[0]?.text
    if (text === undefined) throw new Error('esbuild wrote nothing for the moveMessagePortToContext entry')
    // eslint-disable-next-line no-new-func -- runs the bundle the way a <script> tag would.
    new Function(text)()
    const reached = (globalThis as unknown as Record<string, Promise<Record<string, unknown>> | undefined>)[RESULT]
    if (reached === undefined) throw new Error('the bundle did not run to its end')
    return await reached
  }

  it('leave worker_threads without the context engine and its parser, which only vm brings', async () => {
    const bundle = async (specifier: string): Promise<string> => {
      const built = await esbuild.build({
        stdin: { contents: `import * as m from '${specifier}'\nglobalThis.${RESULT}_${specifier} = m`, resolveDir: REPO_ROOT, sourcefile: `${specifier}-entry.js`, loader: 'js' },
        bundle: true,
        platform: 'browser',
        format: 'iife',
        write: false,
        plugins: [orivonShimPlugin()],
        logLevel: 'silent'
      })
      return built.outputFiles[0]?.text ?? ''
    }
    const threads = await bundle('worker_threads')
    // The banner esbuild writes above each module; the bare name of a package turns up in data lists of unrelated modules.
    expect(threads).toContain('// src/shim/polyfills/vm-port.ts')
    expect(threads).not.toContain('// src/shim/polyfills/vm-context.ts')
    expect(threads).not.toContain('// node_modules/acorn/')
    expect(await bundle('vm')).toContain('// node_modules/acorn/')
  }, 60_000)

  it('are Node\'s in the module the shim tests import', () => {
    const { result, peer } = moved(shim)
    const handle = Object.getPrototypeOf(Object.getPrototypeOf(result))
    expect([shim.wt.moveMessagePortToContext.name, result.constructor.name, handle.constructor.name]).toEqual(['moveMessagePortToContext', 'MessagePort', 'HandleWrap'])
    return new Promise<void>((resolve) => {
      result.onmessage = (event: object) => { expect(event.constructor.name).toBe('MessageEvent'); resolve() }
      result.start()
      peer.postMessage(1)
    })
  })

  it.each([false, true])('are Node\'s in a page bundle that renames a name another module holds (minified: %s)', async (minify) => {
    expect(await bundled(minify)).toEqual({ fn: 'moveMessagePortToContext', port: 'MessagePort', handle: 'HandleWrap', event: 'MessageEvent', inspected: '[object Object]' })
  }, 60_000)
})
