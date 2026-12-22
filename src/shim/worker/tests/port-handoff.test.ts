// A port handed on keeps the messages that had already reached it. A web port delivers only by event, so a wrapper that
// read its port the moment it was wrapped would hold such messages in a queue the next owner never sees (Node delivers
// ['m1', 'm2'] in the case below, measured in a thread in Chromium and in Node 24.11.1); the wrapper reads only once
// the port is started or `receiveMessageOnPort` asks, and what a port holds until then travels with it.

import * as nodeWorkerThreads from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { createMessageChannel, receiveMessageOnPort, wrapPort } from '../node-port.js'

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
