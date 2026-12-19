// receiveMessageOnPort and the queue behind it, each case read against Node's own `node:worker_threads` where the
// answer is Node's: a message posted in this realm is readable the same turn, read once, in order, and what a listener
// had not taken is what a port that leaves this realm takes with it.

import * as nodeWorkerThreads from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { createMessageChannel, receiveMessageOnPort, wrapPort } from '../node-port.js'

/** Waits, in turns, until `done` holds: a delivery is a task, and how many tasks fit in a fixed wait depends on the load. */
async function until (done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400; turn++) {
    if (done()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('never happened')
}

/** The next message `port` has, waiting for one to reach it. */
async function nextOn (port: Parameters<typeof receiveMessageOnPort>[0]): Promise<unknown> {
  let read: { message: unknown } | undefined
  await until(() => { read = receiveMessageOnPort(port); return read !== undefined })
  return read
}

/** What a call throws, as a comparable record. */
function thrown (call: () => unknown): { name: string, code: unknown, message: string } | undefined {
  try { call() } catch (error) { const { name, code, message } = error as { name: string, code?: unknown, message: string }; return { name, code, message } }
  return undefined
}

describe('receiveMessageOnPort', () => {
  it('reads what was just posted, in order, once, then answers undefined, as Node does', () => {
    const shim = createMessageChannel()
    const node = new nodeWorkerThreads.MessageChannel()
    for (const port of [shim.port1, node.port1]) { port.postMessage({ a: 1 }); port.postMessage('two'); port.postMessage(undefined); port.postMessage(null) }
    const read = (port: unknown, receive: (port: never) => unknown): unknown[] => [receive(port as never), receive(port as never), receive(port as never), receive(port as never), receive(port as never)]
    const fromShim = read(shim.port2, receiveMessageOnPort)
    const fromNode = read(node.port2, nodeWorkerThreads.receiveMessageOnPort as (port: never) => unknown)
    expect(fromShim).toEqual(fromNode)
    expect(fromShim).toEqual([{ message: { a: 1 } }, { message: 'two' }, { message: undefined }, { message: null }, undefined])
    node.port1.close()
  })

  it('answers undefined for a port nothing was posted to', () => {
    expect(receiveMessageOnPort(createMessageChannel().port2)).toBeUndefined()
  })

  it('refuses anything that is not a port as Node does', () => {
    for (const value of [1, {}, undefined, null, 'port']) {
      const expected = thrown(() => nodeWorkerThreads.receiveMessageOnPort(value as never))
      expect(expected).toMatchObject({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
      expect(thrown(() => receiveMessageOnPort(value))).toEqual(expected)
    }
  })

  it('reads a clone made when the message was posted, not the object itself', () => {
    const { port1, port2 } = createMessageChannel()
    const sent = { list: [1, 2], when: new Date(0), nested: new Map([['k', { v: 1 }]]) }
    port1.postMessage(sent)
    sent.list.push(3)
    const { message } = receiveMessageOnPort(port2) as { message: typeof sent }
    expect(message).not.toBe(sent)
    expect(message.list).toEqual([1, 2])
    expect(message.when).toEqual(new Date(0))
    expect(message.nested.get('k')).toEqual({ v: 1 })
  })

  it('throws the clone error from postMessage itself, before anything is queued', () => {
    const { port1, port2 } = createMessageChannel()
    expect(() => port1.postMessage(() => {})).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
    expect(receiveMessageOnPort(port2)).toBeUndefined()
  })

  it('takes a message away from a listener attached before it was posted, and the listener sees the rest, as in Node', async () => {
    for (const make of [createMessageChannel, () => new nodeWorkerThreads.MessageChannel()]) {
      const { port1, port2 } = make() as ReturnType<typeof createMessageChannel>
      const seen: unknown[] = []
      port2.on('message', (value: unknown) => seen.push(value))
      port1.postMessage(1); port1.postMessage(2); port1.postMessage(3)
      const receive = (make === createMessageChannel ? receiveMessageOnPort : nodeWorkerThreads.receiveMessageOnPort) as (port: unknown) => unknown
      expect(receive(port2)).toEqual({ message: 1 })
      await until(() => seen.length === 2)
      expect(seen).toEqual([2, 3])
      port1.close()
    }
  })

  it('does not start a port, and a listener attached afterwards gets only what was left', async () => {
    const { port1, port2 } = createMessageChannel()
    port1.postMessage('x'); port1.postMessage('y')
    expect(receiveMessageOnPort(port2)).toEqual({ message: 'x' })
    const seen: unknown[] = []
    port2.on('message', (value: unknown) => seen.push(value))
    await until(() => seen.length === 1)
    expect(seen).toEqual(['y'])
    port1.close()
  })

  it('still reads what was queued before the sender closed, and a started peer gets its messages before its close', async () => {
    const quiet = createMessageChannel()
    quiet.port1.postMessage('before close')
    quiet.port1.close()
    expect(receiveMessageOnPort(quiet.port2)).toEqual({ message: 'before close' })
    expect(receiveMessageOnPort(quiet.port2)).toBeUndefined()

    const listening = createMessageChannel()
    const events: unknown[] = []
    listening.port2.on('message', (value: unknown) => events.push(value))
    listening.port2.on('close', () => events.push('close'))
    listening.port1.postMessage('a'); listening.port1.postMessage('b')
    listening.port1.close()
    await until(() => events.length === 3)
    expect(events).toEqual(['a', 'b', 'close'])
  })

  it('drops a post to a port whose peer closed, and reads nothing after the reader itself closed', () => {
    const { port1, port2 } = createMessageChannel()
    port2.close()
    port1.postMessage('late')
    expect(receiveMessageOnPort(port2)).toBeUndefined()
  })
})

describe('delivery to a listener', () => {
  it('is never synchronous with the post, and each message runs in a task of its own so what a listener awaits has run first', async () => {
    const { port1, port2 } = createMessageChannel()
    const order: string[] = []
    port2.on('message', async (value: unknown) => {
      order.push(`got ${String(value)}`)
      await null
      order.push(`after ${String(value)}`)
    })
    port1.postMessage(1); port1.postMessage(2)
    order.push('posted')
    await until(() => order.length === 5)
    expect(order).toEqual(['posted', 'got 1', 'after 1', 'got 2', 'after 2'])
    port1.close()
  })
})

describe('a message that carries a port, or a buffer', () => {
  it('is read the same turn, and the port it carries works as a port of the pair it came from', async () => {
    const { port1, port2 } = createMessageChannel()
    const inner = createMessageChannel()
    port1.postMessage({ port: inner.port2 }, [inner.port2])
    const { message } = receiveMessageOnPort(port2) as { message: { port: ReturnType<typeof wrapPort> } }
    inner.port1.postMessage('through the carried port')
    expect(await nextOn(message.port)).toEqual({ message: 'through the carried port' })
    message.port.close(); inner.port1.close(); port1.close()
  })

  it('detaches a buffer named in the transfer list as the clone takes it', () => {
    const { port1, port2 } = createMessageChannel()
    const buffer = new ArrayBuffer(8)
    port1.postMessage(buffer, [buffer])
    expect(buffer.byteLength).toBe(0)
    expect((receiveMessageOnPort(port2) as { message: ArrayBuffer }).message.byteLength).toBe(8)
  })
})

describe('a pair that leaves this realm', () => {
  it('takes the messages its leaving end had not read, ahead of the ones the other end posts afterwards', async () => {
    const { port1, port2 } = createMessageChannel()
    port1.postMessage('first'); port1.postMessage('second')
    const carrier = new MessageChannel()
    const arrival = new Promise<unknown>((resolve) => { carrier.port2.onmessage = (event) => { resolve(event.data) } })
    carrier.port1.postMessage({ port: port2.rawPort() }, [port2.rawPort()])
    const moved = wrapPort(((await arrival) as { port: MessagePort }).port)
    port1.postMessage('third')
    const seen: unknown[] = []
    await new Promise<void>((resolve) => { moved.on('message', (value: unknown) => { seen.push(value); if (seen.length === 3) resolve() }) })
    expect(seen).toEqual(['first', 'second', 'third'])
    moved.close(); carrier.port1.close()
  })

  it('keeps what the staying end had not read readable, and delivers what the other end posts after the pair left', async () => {
    const { port1, port2 } = createMessageChannel()
    port2.postMessage('to port1')
    const raw = port2.rawPort()
    expect(receiveMessageOnPort(port1)).toEqual({ message: 'to port1' })
    const peer = wrapPort(raw)
    const heard = new Promise((resolve) => { port1.once('message', resolve) })
    peer.postMessage('later')
    expect(await heard).toBe('later')
    port1.close()
  })

  it('tells the other end of a closed port, started or not', async () => {
    const { port1, port2 } = createMessageChannel()
    const closed = new Promise<void>((resolve) => { port1.on('close', resolve) })
    port2.close()
    await closed
  })
})

describe('a port that crossed a realm', () => {
  it('has read what reached it before a listener was attached, and starts delivering the rest when one is', async () => {
    const native = new MessageChannel()
    const wrapped = wrapPort(native.port2)
    native.port1.postMessage('one'); native.port1.postMessage('two'); native.port1.postMessage('three')
    expect(await nextOn(wrapped)).toEqual({ message: 'one' })
    const seen: unknown[] = []
    wrapped.on('message', (value: unknown) => seen.push(value))
    await until(() => seen.length === 2)
    expect(seen).toEqual(['two', 'three'])
    wrapped.close()
  })

  it('cannot read a message that is still on its way: that one arrives only after the caller returns to its event loop', async () => {
    const native = new MessageChannel()
    const wrapped = wrapPort(native.port2)
    native.port1.postMessage('in flight')
    expect(receiveMessageOnPort(wrapped)).toBeUndefined()
    expect(await nextOn(wrapped)).toEqual({ message: 'in flight' })
    wrapped.close()
  })

  it('wraps a port found in a message it reads, one level deep, as it does for a listener', async () => {
    const native = new MessageChannel()
    const wrapped = wrapPort(native.port2)
    const inner = new MessageChannel()
    native.port1.postMessage({ inner: inner.port2 }, [inner.port2])
    const { message } = await nextOn(wrapped) as { message: { inner: { postMessage: unknown } } }
    expect(typeof message.inner.postMessage).toBe('function')
    inner.port1.close(); wrapped.close()
  })
})
