// A port handed on keeps the messages that had already reached it. A web port delivers only by event, so a wrapper that
// read its port the moment it was wrapped would hold such messages in a queue the next owner never sees (Node delivers
// ['m1', 'm2'] in the case below, measured in a thread in Chromium and in Node 24.11.1); the wrapper reads only once
// the port is started or `receiveMessageOnPort` asks, and what a port holds until then travels with it.

import * as nodeWorkerThreads from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { createMessageChannel, receiveMessageOnPort, wrapPort } from '../node-port.js'
import { FORK_LIVENESS_SYMBOL } from '../symbols.js'

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** Waits, in turns, until `done` holds. */
async function until (done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400; turn++) {
    if (done()) return
    await sleep(5)
  }
  throw new Error('never happened')
}

describe('a port handed on after a message reached it', () => {
  it('delivers that message, then the ones posted afterwards, as Node does', async () => {
    // Node's own answer: the holder never listens, hands the port on, and the next owner hears both.
    const node = new nodeWorkerThreads.MessageChannel()
    const nodeCarrier = new nodeWorkerThreads.MessageChannel()
    node.port1.postMessage('m1')
    await sleep(30)
    nodeCarrier.port1.postMessage({ p: node.port2 }, [node.port2])
    const nodeBack = await new Promise<{ p: nodeWorkerThreads.MessagePort }>((resolve) => { nodeCarrier.port2.once('message', resolve) })
    const heardByNode: unknown[] = []
    nodeBack.p.on('message', (value: unknown) => heardByNode.push(value))
    node.port1.postMessage('m2')
    await until(() => heardByNode.length === 2)
    expect(heardByNode).toEqual(['m1', 'm2'])
    node.port1.close(); nodeBack.p.close(); nodeCarrier.port1.close()

    // The same through a wrapper that holds the port and listens to nothing.
    const native = new nodeWorkerThreads.MessageChannel()
    const holder = wrapPort(native.port2 as unknown as MessagePort)
    native.port1.postMessage('m1')
    await sleep(30)
    const carrier = createMessageChannel()
    carrier.port1.postMessage({ p: holder }, [holder])
    const { message: back } = await (async () => { let read: { message: unknown } | undefined; await until(() => { read = receiveMessageOnPort(carrier.port2); return read !== undefined }); return read as { message: { p: ReturnType<typeof wrapPort> } } })()
    const heard: unknown[] = []
    back.p.on('message', (value: unknown) => heard.push(value))
    native.port1.postMessage('m2')
    await until(() => heard.length === 2)
    expect(heard).toEqual(['m1', 'm2'])
    native.port1.close(); back.p.close(); carrier.port1.close()
  })

  it('leaves a message in the platform\'s queue while nobody listens to the port or asks for a message, and takes it from there once one asks', async () => {
    const native = new nodeWorkerThreads.MessageChannel()
    const wrapped = wrapPort(native.port2 as unknown as MessagePort)
    native.port1.postMessage('waiting')
    await sleep(30)
    // Nothing read it, so a port that took it from the platform's queue would answer now.
    expect(receiveMessageOnPort(wrapped)).toBeUndefined()
    let read: { message: unknown } | undefined
    await until(() => { read = receiveMessageOnPort(wrapped); return read !== undefined })
    expect(read).toEqual({ message: 'waiting' })
    wrapped.close(); native.port1.close()
  })

  it('still delivers to a listener what reached the port before the listener was attached', async () => {
    const native = new nodeWorkerThreads.MessageChannel()
    const wrapped = wrapPort(native.port2 as unknown as MessagePort)
    native.port1.postMessage('one'); native.port1.postMessage('two')
    await sleep(20)
    const heard: unknown[] = []
    wrapped.on('message', (value: unknown) => heard.push(value))
    await until(() => heard.length === 2)
    expect(heard).toEqual(['one', 'two'])
    wrapped.close(); native.port1.close()
  })
})

/** The next owner of a port: what a carrier channel delivers when `holder` is posted to it, in one turn. */
async function handOn<T extends { on: (event: string, listener: (...args: any[]) => void) => unknown }> (holder: unknown): Promise<T> {
  const carrier = createMessageChannel()
  carrier.port1.postMessage({ p: holder }, [holder])
  let read: { message: unknown } | undefined
  await until(() => { read = receiveMessageOnPort(carrier.port2); return read !== undefined })
  carrier.port1.close()
  return (read as unknown as { message: { p: T } }).message.p
}

/**
 * A wrapped port that has read `count` messages into its queue before anything started it: the peer posted them, the
 * wrapper was asked for a message once (which reads the platform port) and found none yet.
 */
async function portHoldingRead (count: number): Promise<{ peer: nodeWorkerThreads.MessagePort, holder: ReturnType<typeof wrapPort> }> {
  const native = new nodeWorkerThreads.MessageChannel()
  const holder = wrapPort(native.port2 as unknown as MessagePort)
  expect(receiveMessageOnPort(holder)).toBeUndefined()
  for (let number = 1; number <= count; number++) native.port1.postMessage(`m${number}`)
  await sleep(30)
  return { peer: native.port1, holder }
}

describe('a started port handed on with messages waiting', () => {
  it('hands the waiting messages to the next owner ahead of everything posted afterwards, as Node does, when it is started and handed on in one turn', async () => {
    // Node's own answer: a port with three messages waiting, started and handed on at once.
    const node = new nodeWorkerThreads.MessageChannel()
    const nodeCarrier = new nodeWorkerThreads.MessageChannel()
    for (const text of ['m1', 'm2', 'm3']) node.port1.postMessage(text)
    await sleep(30)
    const heardByFormerNode: unknown[] = []
    node.port2.on('message', (value: unknown) => heardByFormerNode.push(value))
    nodeCarrier.port1.postMessage({ p: node.port2 }, [node.port2])
    const nodeBack = await new Promise<{ p: nodeWorkerThreads.MessagePort }>((resolve) => { nodeCarrier.port2.once('message', resolve) })
    const heardByNode: unknown[] = []
    nodeBack.p.on('message', (value: unknown) => heardByNode.push(value))
    node.port1.postMessage('m4')
    await until(() => heardByNode.length === 4)
    expect(heardByNode).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(heardByFormerNode).toEqual([])
    node.port1.close(); nodeBack.p.close(); nodeCarrier.port1.close()

    const { peer, holder } = await portHoldingRead(3)
    const heardByFormer: unknown[] = []
    holder.on('message', (value: unknown) => heardByFormer.push(value))
    const next = await handOn<ReturnType<typeof wrapPort>>(holder)
    const heard: unknown[] = []
    next.on('message', (value: unknown) => heard.push(value))
    peer.postMessage('m4')
    await until(() => heard.length === 4)
    expect(heard).toEqual(['m1', 'm2', 'm3', 'm4'])
    await sleep(20)
    expect(heardByFormer).toEqual([])
    peer.close(); next.close()
  })

  it('hands on what is left when the first listener hands the port on from inside its own call, as Node does', async () => {
    const node = new nodeWorkerThreads.MessageChannel()
    const nodeCarrier = new nodeWorkerThreads.MessageChannel()
    for (const text of ['m1', 'm2', 'm3']) node.port1.postMessage(text)
    await sleep(30)
    const heardByFormerNode: unknown[] = []
    node.port2.on('message', (value: unknown) => {
      heardByFormerNode.push(value)
      if (value === 'm1') nodeCarrier.port1.postMessage({ p: node.port2 }, [node.port2])
    })
    const nodeBack = await new Promise<{ p: nodeWorkerThreads.MessagePort }>((resolve) => { nodeCarrier.port2.once('message', resolve) })
    const heardByNode: unknown[] = []
    nodeBack.p.on('message', (value: unknown) => heardByNode.push(value))
    node.port1.postMessage('m4')
    await until(() => heardByNode.length === 3)
    expect(heardByFormerNode).toEqual(['m1'])
    expect(heardByNode).toEqual(['m2', 'm3', 'm4'])
    node.port1.close(); nodeBack.p.close(); nodeCarrier.port1.close()

    const { peer, holder } = await portHoldingRead(3)
    const carrier = createMessageChannel()
    const heardByFormer: unknown[] = []
    holder.on('message', (value: unknown) => {
      heardByFormer.push(value)
      if (value === 'm1') carrier.port1.postMessage({ p: holder }, [holder])
    })
    let read: { message: { p: ReturnType<typeof wrapPort> } } | undefined
    await until(() => { read = receiveMessageOnPort(carrier.port2) as typeof read; return read !== undefined })
    const next = (read as { message: { p: ReturnType<typeof wrapPort> } }).message.p
    const heard: unknown[] = []
    next.on('message', (value: unknown) => heard.push(value))
    peer.postMessage('m4')
    await until(() => heard.length === 3)
    expect(heardByFormer).toEqual(['m1'])
    expect(heard).toEqual(['m2', 'm3', 'm4'])
    peer.close(); next.close(); carrier.port1.close()
  })

  it('carries what the next owner posts back to the other end, and passes a port in a message through at any depth', async () => {
    const { peer, holder } = await portHoldingRead(1)
    holder.on('message', () => {})
    const next = await handOn<ReturnType<typeof wrapPort>>(holder)
    const heardByPeer: unknown[] = []
    peer.on('message', (value: unknown) => heardByPeer.push(value))
    next.postMessage('reply')
    await until(() => heardByPeer.length === 1)
    expect(heardByPeer).toEqual(['reply'])
    // A port the other end sends after the relay was made reaches the next owner as a port, a port of its own back to the other end.
    const inner = new nodeWorkerThreads.MessageChannel()
    const heardByNext: Array<{ nested: { port: unknown } }> = []
    next.on('message', (value: { nested: { port: unknown } }) => heardByNext.push(value))
    peer.postMessage({ nested: { port: inner.port2 } }, [inner.port2])
    await until(() => heardByNext.length === 2)
    const arrived = heardByNext[1]?.nested.port as ReturnType<typeof wrapPort>
    expect(arrived).toBeInstanceOf(Object)
    const innerHeard: unknown[] = []
    inner.port1.on('message', (value: unknown) => innerHeard.push(value))
    arrived.postMessage('through the relay')
    await until(() => innerHeard.length === 1)
    expect(innerHeard).toEqual(['through the relay'])
    peer.close(); next.close(); arrived.close(); inner.port1.close()
  })

  it('closes the next owner\'s port after the last message when the other end closes, and the other end when the next owner closes', async () => {
    const { peer, holder } = await portHoldingRead(1)
    holder.on('message', () => {})
    const next = await handOn<ReturnType<typeof wrapPort>>(holder)
    const events: string[] = []
    next.on('message', (value: unknown) => events.push(`message ${String(value)}`))
    next.on('close', () => events.push('close'))
    peer.postMessage('last')
    peer.close()
    await until(() => events.includes('close'))
    expect(events).toEqual(['message m1', 'message last', 'close'])

    const second = await portHoldingRead(1)
    second.holder.on('message', () => {})
    const owner = await handOn<ReturnType<typeof wrapPort>>(second.holder)
    owner.on('message', () => {})
    let peerClosed = false
    second.peer.on('close', () => { peerClosed = true })
    owner.close()
    await until(() => peerClosed)
  })

  it('keeps a port working when the post that was to hand it on fails, with what it held still ahead of what comes after', async () => {
    const { peer, holder } = await portHoldingRead(2)
    const heard: unknown[] = []
    holder.on('message', (value: unknown) => heard.push(value))
    const carrier = createMessageChannel()
    expect(() => { carrier.port1.postMessage({ p: holder, refused: () => {} }, [holder]) }).toThrow(/could not be cloned/)
    peer.postMessage('m3')
    await until(() => heard.length === 3)
    expect(heard).toEqual(['m1', 'm2', 'm3'])
    // And the same port still goes on to a next owner afterwards, with everything the second try has not read yet.
    peer.postMessage('m4')
    const next = await handOn<ReturnType<typeof wrapPort>>(holder)
    const heardByNext: unknown[] = []
    next.on('message', (value: unknown) => heardByNext.push(value))
    peer.postMessage('m5')
    await until(() => heardByNext.length >= 1 && heardByNext.at(-1) === 'm5')
    expect([...heard, ...heardByNext]).toEqual(['m1', 'm2', 'm3', 'm4', 'm5'])
    peer.close(); next.close(); carrier.port1.close()
  })

  it('carries a stream and bytes that were waiting, and one sent afterwards, as they arrived', async () => {
    const { peer, holder } = await portHoldingRead(1)
    const streamOf = (text: string): ReadableStream<string> => new ReadableStream({ start (controller) { controller.enqueue(text); controller.close() } })
    const first = streamOf('waiting')
    peer.postMessage({ stream: first, bytes: new Uint8Array([1, 2, 3]) }, [first as never])
    // Read into the wrapper's queue: asking takes the first message and leaves this one waiting.
    holder.on('message', () => {})
    const next = await handOn<ReturnType<typeof wrapPort>>(holder)
    const heard: any[] = []
    next.on('message', (value: unknown) => heard.push(value))
    const second = streamOf('later')
    peer.postMessage({ stream: second }, [second as never])
    await until(() => heard.length === 3)
    expect([...heard[1].bytes]).toEqual([1, 2, 3])
    expect((await heard[1].stream.getReader().read()).value).toBe('waiting')
    expect((await heard[2].stream.getReader().read()).value).toBe('later')
    peer.close(); next.close()
  })

  it('holds a thread while the relay is the port\'s only path, and lets it go once an end closes', async () => {
    let held = 0
    const realm = globalThis as Record<symbol, unknown>
    realm[FORK_LIVENESS_SYMBOL] = { ref: () => { held++ }, unref: () => { held-- } }
    try {
      const { peer, holder } = await portHoldingRead(1)
      holder.on('message', () => {})
      const next = await handOn<ReturnType<typeof wrapPort>>(holder)
      expect(held).toBe(1)
      next.close()
      await until(() => held === 0)
      peer.close()
    } finally { delete realm[FORK_LIVENESS_SYMBOL] }
  })

  it('hands on what reached the second end of a pair whose first end had left already, as Node does', async () => {
    const node = new nodeWorkerThreads.MessageChannel()
    const nodeCarrier = new nodeWorkerThreads.MessageChannel()
    node.port1.postMessage('a')
    nodeCarrier.port1.postMessage({ p: node.port1 }, [node.port1])
    const nodeFirst = await new Promise<{ p: nodeWorkerThreads.MessagePort }>((resolve) => { nodeCarrier.port2.once('message', resolve) })
    nodeCarrier.port1.postMessage({ p: node.port2 }, [node.port2])
    const nodeSecond = await new Promise<{ p: nodeWorkerThreads.MessagePort }>((resolve) => { nodeCarrier.port2.once('message', resolve) })
    const heardByNode: unknown[] = []
    nodeSecond.p.on('message', (value: unknown) => heardByNode.push(value))
    nodeFirst.p.postMessage('b')
    await until(() => heardByNode.length === 2)
    expect(heardByNode).toEqual(['a', 'b'])
    nodeFirst.p.close(); nodeSecond.p.close(); nodeCarrier.port1.close()

    const { port1, port2 } = createMessageChannel()
    port1.postMessage('a')
    const first = await handOn<ReturnType<typeof wrapPort>>(port1)
    const second = await handOn<ReturnType<typeof wrapPort>>(port2)
    const heard: unknown[] = []
    second.on('message', (value: unknown) => heard.push(value))
    first.postMessage('b')
    await until(() => heard.length === 2)
    expect(heard).toEqual(['a', 'b'])
    first.close(); second.close()
  })
})
