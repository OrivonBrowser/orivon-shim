// The thread hub: where thread ids come from, the registry from id to control port, and a thread's link to the root's.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { NESTED_ID_BASE, NESTED_ID_BLOCK, THREAD_HUB_SYMBOL, installLinkHub, threadHub } from '../thread-hub.js'

const holder = globalThis as unknown as Record<symbol, unknown>

afterEach(() => {
  delete holder[THREAD_HUB_SYMBOL]
  vi.unstubAllGlobals()
})

describe('the root hub', () => {
  it('numbers the threads it starts 1, 2, 3 and is one hub per realm', () => {
    const hub = threadHub()
    expect([hub.nextId(), hub.nextId(), hub.nextId()]).toEqual([1, 2, 3])
    expect(threadHub()).toBe(hub)
  })

  it('gives each thread a block of ids for its own threads, apart from the ids the root hands out', () => {
    const hub = threadHub()
    const first = hub.allocate()
    const second = hub.allocate()
    expect(first).toEqual({ id: 1, idBlock: { next: NESTED_ID_BASE, end: NESTED_ID_BASE + NESTED_ID_BLOCK } })
    expect(second.idBlock).toEqual({ next: NESTED_ID_BASE + NESTED_ID_BLOCK, end: NESTED_ID_BASE + 2 * NESTED_ID_BLOCK })
  })

  it('draws every id from one shared counter where the site is cross-origin isolated', () => {
    vi.stubGlobal('crossOriginIsolated', true)
    const hub = threadHub()
    const first = hub.allocate()
    const second = hub.allocate()
    expect([first.id, second.id]).toEqual([1, 2])
    expect(first.idBlock).toBeUndefined()
    expect(first.idCounter).toBeInstanceOf(SharedArrayBuffer)
    expect(second.idCounter).toBe(first.idCounter)
  })

  it('files a control port under its id, answers portOf, and closes the port on unregister', async () => {
    const hub = threadHub()
    const { port1, port2 } = new MessageChannel()
    hub.register(7, port1)
    expect(hub.portOf(7)).toBe(port1)
    expect(hub.portOf(8)).toBeUndefined()
    const closed = new Promise((resolve) => { port2.addEventListener('close', resolve) })
    hub.unregister(7)
    expect(hub.portOf(7)).toBeUndefined()
    await closed
  })

  it('forgets a thread whose end of the channel closes', async () => {
    const hub = threadHub()
    const { port1, port2 } = new MessageChannel()
    hub.register(4, port1)
    port2.close()
    await vi.waitFor(() => { expect(hub.portOf(4)).toBeUndefined() })
  })

  it('hands what a thread posts that it does not answer itself to whoever listens, with the thread\'s id', async () => {
    const hub = threadHub()
    const seen: unknown[] = []
    hub.onControl((id, message) => { seen.push([id, message]) })
    const { port1, port2 } = new MessageChannel()
    hub.register(5, port1)
    port2.postMessage({ type: 'ping' })
    await vi.waitFor(() => { expect(seen).toEqual([[5, { type: 'ping' }]]) })
    hub.unregister(5)
  })
})

describe('a thread\'s link to the hub', () => {
  it('numbers its threads from the block it was given and hands the upper half of the rest to each', () => {
    const link = installLinkHub(globalThis, undefined, { idBlock: { next: 100, end: 110 } })
    expect(link.allocate()).toEqual({ id: 100, idBlock: { next: 106, end: 110 } })
    expect(link.allocate()).toEqual({ id: 101, idBlock: { next: 104, end: 106 } })
    expect(threadHub()).toBe(link)
  })

  it('fails with a Node-coded error once its block is used up', () => {
    const link = installLinkHub(globalThis, undefined, { idBlock: { next: 100, end: 101 } })
    expect(link.allocate().id).toBe(100)
    expect(() => link.allocate()).toThrow(expect.objectContaining({ code: 'ERR_WORKER_INIT_FAILED' }))
  })

  it('takes ids from the counter the root shares where there is one, so ids stay in order across threads', () => {
    vi.stubGlobal('crossOriginIsolated', true)
    const root = threadHub()
    const first = root.allocate()
    delete holder[THREAD_HUB_SYMBOL]
    const link = installLinkHub(globalThis, undefined, { idCounter: first.idCounter as SharedArrayBuffer })
    expect([link.nextId(), link.nextId()]).toEqual([2, 3])
    expect(root.nextId()).toBe(4)
  })

  it('numbers from a counter of its own when it was started with neither', () => {
    const link = installLinkHub(globalThis, undefined, {})
    expect([link.nextId(), link.nextId()]).toEqual([1, 2])
  })

  it('registers a nested thread with the root over its control port, and the root files that thread\'s own port', async () => {
    const root = threadHub()
    const control = new MessageChannel()
    root.register(1, control.port1)
    delete holder[THREAD_HUB_SYMBOL]
    const link = installLinkHub(globalThis, control.port2, { idBlock: { next: 100, end: 200 } })
    const nested = new MessageChannel()
    link.register(100, nested.port1)
    await vi.waitFor(() => { expect(root.portOf(100)).toBeDefined() })
    // The root's port reaches the nested thread's end of the channel: a message posted on one arrives on the other.
    const arrived = new Promise((resolve) => { nested.port2.addEventListener('message', (event) => { resolve((event as MessageEvent).data) }) })
    nested.port2.start()
    root.portOf(100)?.postMessage('hello nested')
    expect(await arrived).toBe('hello nested')
    link.unregister(100)
    await vi.waitFor(() => { expect(root.portOf(100)).toBeUndefined() })
    root.unregister(1)
  })

  it('stops what it was handed when its thread ends, and not what was let go', () => {
    const link = installLinkHub(globalThis, undefined, { idBlock: { next: 1, end: 9 } })
    const stopped: string[] = []
    link.adopt(() => stopped.push('a'))
    const release = link.adopt(() => stopped.push('b'))
    release()
    link.stopChildren()
    expect(stopped).toEqual(['a'])
  })
})
