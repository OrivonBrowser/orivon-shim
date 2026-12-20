// A port's channel handed to another wrapper (what `vm.moveMessagePortToContext` does with a port): the new wrapper has
// what had reached the old one, the end it is paired with, and the web port under it, and the old one goes quiet. A port
// that stands for a wrapper (the port of a context) is read and transferred as that wrapper is.

import * as nodeWorkerThreads from 'node:worker_threads'
import { describe, expect, it, vi } from 'vitest'
import { createMessageChannel, receiveMessageOnPort, standInFor, transferredAway, wrapPort, wrapperOf } from '../node-port.js'

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

async function until (done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400; turn++) {
    if (done()) return
    await sleep(5)
  }
  throw new Error('never happened')
}

describe('detach', () => {
  it('gives the new wrapper what had reached the old one and the end it is paired with, and the old one sends and delivers nothing', async () => {
    const { port1, port2 } = createMessageChannel()
    port1.postMessage('before')
    const moved = port2.detach()
    expect(moved).toBeDefined()
    if (moved === undefined) return
    expect(moved).not.toBe(port2)
    expect(receiveMessageOnPort(port2)).toBeUndefined()
    expect(receiveMessageOnPort(moved)).toEqual({ message: 'before' })
    port1.postMessage('after')
    expect(receiveMessageOnPort(moved)).toEqual({ message: 'after' })
    // What the new wrapper posts reaches the paired end, and what the old one posts reaches nobody.
    const heard: unknown[] = []
    port1.on('message', (value: unknown) => heard.push(value))
    moved.postMessage('from moved')
    port2.postMessage('from the old one')
    await until(() => heard.length === 1)
    await sleep(20)
    expect(heard).toEqual(['from moved'])
    // The old one closes nothing the other end can see.
    let closed = false
    port1.on('close', () => { closed = true })
    port2.close()
    await sleep(20)
    expect(closed).toBe(false)
    expect(port2.hasRef()).toBe(false)
    port1.close()
  })

  it('answers undefined for a closed port, and an inert wrapper for one that was detached already', () => {
    const closing = createMessageChannel()
    closing.port2.close()
    expect(closing.port2.detach()).toBeUndefined()
    closing.port1.close()
    const { port1, port2 } = createMessageChannel()
    port2.detach()
    const again = port2.detach()
    expect(again).toBeDefined()
    again?.postMessage('nothing')
    expect(receiveMessageOnPort(port1)).toBeUndefined()
    port1.close()
  })

  it('goes on reading a platform port the old wrapper was reading, into the new wrapper\'s queue', async () => {
    const native = new nodeWorkerThreads.MessageChannel()
    const wrapped = wrapPort(native.port2 as unknown as MessagePort)
    native.port1.postMessage('a'); native.port1.postMessage('b')
    await until(() => { const taken = receiveMessageOnPort(wrapped); if (taken !== undefined) native.port1.postMessage('requeue-' + String(taken.message)); return taken !== undefined })
    // 'a' was taken, 'b' has reached the queue or will: the rest goes to the new wrapper.
    const moved = wrapped.detach()
    native.port1.postMessage('c')
    const seen: unknown[] = []
    await until(() => { for (let taken = receiveMessageOnPort(moved); taken !== undefined; taken = receiveMessageOnPort(moved)) seen.push(taken.message); return seen.includes('c') })
    expect(seen).toEqual(expect.arrayContaining(['c']))
    expect(seen.indexOf('b')).toBeLessThan(seen.indexOf('c'))
    expect(receiveMessageOnPort(wrapped)).toBeUndefined()
    moved?.close(); native.port1.close()
  })

  it('answers undefined for a port that has left in a transfer list, in this realm or to another, and for what the list was named only', async () => {
    const carrier = createMessageChannel()
    const inRealm = createMessageChannel()
    const crossing = createMessageChannel()
    const namedOnly = createMessageChannel()
    carrier.port1.postMessage({ p: inRealm.port1 }, [inRealm.port1])
    expect(inRealm.port1.detach()).toBeUndefined()
    const native = new nodeWorkerThreads.MessageChannel()
    const web = wrapPort(native.port1 as unknown as MessagePort)
    carrier.port1.postMessage('web', [native.port1 as never])
    expect(web.detach()).toBeUndefined()
    carrier.port1.postMessage('named only', [namedOnly.port1])
    expect(namedOnly.port1.detach()).toBeUndefined()
    // A post that threw transferred nothing.
    expect(() => carrier.port1.postMessage(() => 1, [crossing.port1])).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
    expect(crossing.port1.detach()).toBeDefined()
    // Whatever carries a transfer list on (a thread's start, a message to another thread) says so the same way.
    const listed = createMessageChannel()
    transferredAway([listed.port1])
    expect(listed.port1.detach()).toBeUndefined()
    for (const port of [carrier.port1, carrier.port2, inRealm.port2, crossing.port2, namedOnly.port2, listed.port2, native.port2]) port.close()
  })

  it('refuses to transfer a port that was detached', () => {
    const { port1, port2 } = createMessageChannel()
    port2.detach()
    expect(() => port1.postMessage(1, [port2])).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
    port1.close()
  })
})

describe('a port that stands for a wrapper', () => {
  it('is read by receiveMessageOnPort and transferred as the channel it stands on', async () => {
    const { port1, port2 } = createMessageChannel()
    const standIn = {}
    standInFor(standIn, port2)
    expect(wrapperOf(standIn)).toBe(port2)
    expect(wrapperOf({})).toBeUndefined()
    expect(wrapperOf(1)).toBeUndefined()
    port1.postMessage('to the stand-in')
    expect(receiveMessageOnPort(standIn)).toEqual({ message: 'to the stand-in' })

    const carrier = createMessageChannel()
    carrier.port1.postMessage({ p: standIn }, [standIn])
    await until(() => { const taken = receiveMessageOnPort(carrier.port2); if (taken === undefined) return false; const { p } = taken.message as { p: { once: (event: string, listener: (value: unknown) => void) => void } }; p.once('message', (value) => { got = value }); return true })
    let got: unknown
    port1.postMessage('after the move')
    await until(() => got !== undefined)
    expect(got).toBe('after the move')
    port1.close(); carrier.port1.close()
  })
  it('is found by another copy of the module, whichever copy filed it, as a wrapper is', async () => {
    const { port1, port2 } = createMessageChannel()
    const standIn = {}
    standInFor(standIn, port2)
    // The runtime's bundle and an app's bundle each hold a copy of node-port.ts in one realm.
    vi.resetModules()
    const other = await import('../node-port.js')
    expect(other.wrapperOf(standIn)).toBe(port2)
    port1.postMessage('read by the other copy')
    expect(other.receiveMessageOnPort(standIn)).toEqual({ message: 'read by the other copy' })
    const made = other.createMessageChannel()
    const filedByOther = {}
    other.standInFor(filedByOther, made.port2)
    expect(wrapperOf(filedByOther)).toBe(made.port2)
    made.port1.postMessage('read by this copy')
    expect(receiveMessageOnPort(filedByOther)).toEqual({ message: 'read by this copy' })
    port1.close(); made.port1.close()
  })
})
