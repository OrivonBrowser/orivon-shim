// A port at any depth in a message arrives as a MessagePort, for `postMessage`, a thread's `workerData` and
// `postMessageToThread`: Node hands one wherever the structured clone finds it (measured in Node 24.11.1 and, for the
// shim's own channel and threads, in Chromium). Only plain objects, arrays, Maps and Sets are entered, as a clone does.

import { EventEmitter } from 'node:events'
import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NodeMessagePort, createMessageChannel, receiveMessageOnPort } from '../node-port.js'
import { THREAD_HUB_SYMBOL, threadHub } from '../thread-hub.js'
import { createPostMessageToThread, installRootRouter, installThreadMessages } from '../thread-messages.js'

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** Waits, in turns, until `done` holds. */
async function until (done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400; turn++) {
    if (done()) return
    await sleep(5)
  }
  throw new Error('never happened')
}

/** What a received value holds where a port should be: whether it answers as a MessagePort and what it is called. */
const portLike = (value: unknown): { on: string, name: string | undefined, instance: boolean } => ({
  on: typeof (value as { on?: unknown }).on, name: (value as { constructor?: { name?: string } }).constructor?.name, instance: value instanceof NodeMessagePort
})

describe('a port two levels deep in a message', () => {
  it('arrives as a MessagePort, as it does in Node, whether it sits in an object, an array, a Map or a Set', async () => {
    const inners = [createMessageChannel(), createMessageChannel(), createMessageChannel(), createMessageChannel(), createMessageChannel()]
    const { port1, port2 } = createMessageChannel()
    const arrival = new Promise<Record<string, unknown>>((resolve) => { port2.once('message', resolve) })
    const list = inners.map(({ port2: end }) => end)
    port1.postMessage({ object: { p: list[0] }, array: [[list[1]]], map: new Map([['k', { p: list[2] }]]), set: new Set([{ p: list[3] }]), key: new Map([[list[4], 1]]) }, list)
    const message = await arrival as { object: { p: unknown }, array: [[unknown]], map: Map<string, { p: unknown }>, set: Set<{ p: unknown }>, key: Map<unknown, number> }
    const received = [message.object.p, message.array[0][0], message.map.get('k')?.p, [...message.set][0]?.p, [...message.key.keys()][0]]
    for (const value of received) expect(portLike(value)).toEqual({ on: 'function', name: 'MessagePort', instance: true })

    // Node's own, for the same message.
    const node = new nodeWorkerThreads.MessageChannel()
    const nodeInner = new nodeWorkerThreads.MessageChannel()
    const nodeArrival = new Promise<{ a: { p: unknown } }>((resolve) => { node.port2.once('message', resolve) })
    node.port1.postMessage({ a: { p: nodeInner.port2 } }, [nodeInner.port2])
    const nodeMessage = await nodeArrival
    expect({ on: typeof (nodeMessage.a.p as { on?: unknown }).on, name: (nodeMessage.a.p as { constructor: { name: string } }).constructor.name }).toEqual({ on: 'function', name: 'MessagePort' })

    // The port that arrived is the carried end of its pair.
    const heard = new Promise<unknown>((resolve) => { (received[0] as NodeMessagePort).once('message', resolve) })
    inners[0]?.port1.postMessage('through the carried port')
    expect(await heard).toBe('through the carried port')
    for (const channel of inners) channel.port1.close()
    port1.close(); node.port1.close(); nodeMessage.a.p && (nodeMessage.a.p as { close: () => void }).close(); nodeInner.port1.close()
  })

  it('arrives the same way to receiveMessageOnPort', () => {
    const { port1, port2 } = createMessageChannel()
    const inner = createMessageChannel()
    port1.postMessage({ a: { p: inner.port2 } }, [inner.port2])
    const { message } = receiveMessageOnPort(port2) as { message: { a: { p: unknown } } }
    expect(portLike(message.a.p)).toEqual({ on: 'function', name: 'MessagePort', instance: true })
    inner.port1.close(); port1.close()
  })

  it('keeps a port that appears twice, and a cycle, as one port and one cycle', async () => {
    const { port1, port2 } = createMessageChannel()
    const inner = createMessageChannel()
    const arrival = new Promise<{ x: { p: unknown }, y: { p: unknown }, self?: unknown }>((resolve) => { port2.once('message', resolve) })
    const message: { x: { p: unknown }, y: { p: unknown }, self?: unknown } = { x: { p: inner.port2 }, y: { p: inner.port2 } }
    message.self = message
    port1.postMessage(message, [inner.port2])
    const received = await arrival
    expect(received.x.p).toBe(received.y.p)
    expect(received.self).toBe(received)
    expect(received.x.p).toBeInstanceOf(NodeMessagePort)
    inner.port1.close(); port1.close()
  })

  it('refuses a port that is not in the transfer list, as Node does', () => {
    const { port1 } = createMessageChannel()
    const inner = createMessageChannel()
    expect(() => port1.postMessage({ a: { p: inner.port2 } })).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
    expect(() => new nodeWorkerThreads.MessageChannel().port1.postMessage({ a: { p: new nodeWorkerThreads.MessageChannel().port2 } })).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
    inner.port1.close(); port1.close()
  })
})

describe('postMessageToThread', () => {
  const started: number[] = []
  beforeEach(() => { installRootRouter() })
  afterEach(() => {
    for (const id of started.splice(0)) threadHub().unregister(id)
    delete (globalThis as Record<symbol, unknown>)[THREAD_HUB_SYMBOL]
    process.removeAllListeners('workerMessage')
  })

  it('hands a port two levels deep to the target\'s workerMessage listener as a MessagePort', async () => {
    const control = new MessageChannel()
    threadHub().register(1, control.port1)
    started.push(1)
    const own = new EventEmitter()
    installThreadMessages({}, control.port2, (event, ...args) => own.emit(event, ...args))
    const heard: unknown[] = []
    own.on('workerMessage', (value: unknown) => { heard.push(value) })
    const post = createPostMessageToThread(() => ({ threadId: 0, control: undefined }))
    const inner = createMessageChannel()
    await post(1, { a: { p: inner.port2 } }, [inner.port2])
    expect(heard).toHaveLength(1)
    expect(portLike((heard[0] as { a: { p: unknown } }).a.p)).toEqual({ on: 'function', name: 'MessagePort', instance: true })
    const reached = new Promise<unknown>((resolve) => { ((heard[0] as { a: { p: NodeMessagePort } }).a.p).once('message', resolve) })
    inner.port1.postMessage('through the carried port')
    expect(await reached).toBe('through the carried port')
    inner.port1.close(); control.port1.close()
  })
})
