// The thread hub: where thread ids come from, the registry from id to control port, and a thread's link to the root's.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHILD_ID_SLICE, NESTED_ID_BASE, NESTED_ID_BLOCK, THREAD_HUB_SYMBOL, followDirectory, installLinkHub, threadHub } from '../thread-hub.js'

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

  it('answers a thread\'s request for ids with a block of its own, each different from every other', async () => {
    const hub = threadHub()
    const { port1, port2 } = new MessageChannel()
    hub.register(1, port1)
    const blocks: Array<{ next: number, end: number }> = []
    port2.addEventListener('message', (event) => { const data = (event as MessageEvent).data as { type: string, block: { next: number, end: number } }; if (data.type === 'ids') blocks.push(data.block) })
    port2.start()
    port2.postMessage({ type: 'ids-request' })
    port2.postMessage({ type: 'ids-request' })
    await vi.waitFor(() => { expect(blocks).toHaveLength(2) })
    const fromStart = hub.allocate().idBlock
    expect([...blocks, fromStart].map((block) => block?.next)).toEqual([NESTED_ID_BASE, NESTED_ID_BASE + NESTED_ID_BLOCK, NESTED_ID_BASE + 2 * NESTED_ID_BLOCK])
    expect(blocks[0]?.end).toBe(blocks[1]?.next)
    hub.unregister(1)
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
  it('numbers its threads from the block it was given and hands each a slice of the rest, the upper half of a small one', () => {
    const link = installLinkHub(globalThis, undefined, { idBlock: { next: 100, end: 110 } })
    expect(link.allocate()).toEqual({ id: 100, idBlock: { next: 106, end: 110 } })
    expect(link.allocate()).toEqual({ id: 101, idBlock: { next: 104, end: 106 } })
    expect(threadHub()).toBe(link)
  })

  it('hands a thread it starts a small slice of a large block, and keeps the rest', () => {
    const link = installLinkHub(globalThis, undefined, { idBlock: { next: 1000, end: 1000 + NESTED_ID_BLOCK } })
    const first = link.allocate()
    const second = link.allocate()
    expect(first.id).toBe(1000)
    expect(second.id).toBe(1001)
    const sliceOf = (block: { next: number, end: number } | undefined): number => (block?.end ?? 0) - (block?.next ?? 0)
    expect([sliceOf(first.idBlock), sliceOf(second.idBlock)]).toEqual([CHILD_ID_SLICE, CHILD_ID_SLICE])
    // The slices are cut off the end of the block and never overlap what is numbered next.
    expect(second.idBlock?.end).toBe(first.idBlock?.next)
    expect(link.allocate().id).toBe(1002)
  })

  it('numbers about 3,800 threads started in one turn, before the root has had one to answer, then refuses with a Node-coded error', () => {
    const control = new MessageChannel()
    const link = installLinkHub(globalThis, control.port2, { idBlock: { next: 0, end: NESTED_ID_BLOCK } })
    let started = 0
    try {
      for (;;) { link.allocate(); started++ }
    } catch (error) {
      expect(error).toMatchObject({ code: 'ERR_WORKER_INIT_FAILED' })
    }
    expect(started).toBeGreaterThan(3800)
    expect(started).toBeLessThan(4200)
    control.port1.close()
  })

  it('fails with a Node-coded error once its block is used up', () => {
    const link = installLinkHub(globalThis, undefined, { idBlock: { next: 100, end: 101 } })
    expect(link.allocate().id).toBe(100)
    expect(() => link.allocate()).toThrow(expect.objectContaining({ code: 'ERR_WORKER_INIT_FAILED' }))
  })

  it('asks the root for another block once less than half of one is left, once, and numbers on from the one it gets', async () => {
    const control = new MessageChannel()
    const asked: unknown[] = []
    control.port1.addEventListener('message', (event) => { asked.push((event as MessageEvent).data) })
    control.port1.start()
    const link = installLinkHub(globalThis, control.port2, { idBlock: { next: 0, end: 2 } })
    expect(link.allocate().id).toBe(0)
    expect(link.allocate().id).toBe(1)
    expect(() => link.allocate()).toThrow(expect.objectContaining({ code: 'ERR_WORKER_INIT_FAILED' }))
    await vi.waitFor(() => { expect(asked).toEqual([{ type: 'ids-request' }]) })
    control.port1.postMessage({ type: 'ids', block: { next: 9000, end: 9100 } })
    await vi.waitFor(() => { expect(link.allocate().id).toBe(9000) })
    expect(link.allocate().id).toBe(9001)
    control.port1.close()
  })

  it('ignores an ids message that names no block', async () => {
    const control = new MessageChannel()
    const link = installLinkHub(globalThis, control.port2, { idBlock: { next: 0, end: 1 } })
    control.port1.postMessage({ type: 'ids' })
    control.port1.postMessage({ type: 'ids', block: { next: 'a' } })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(link.allocate().id).toBe(0)
    expect(() => link.allocate()).toThrow(expect.objectContaining({ code: 'ERR_WORKER_INIT_FAILED' }))
    control.port1.close()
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
    // The root also gives the nested thread ids (below); this waits for what the test posts through the root's port.
    const arrived = new Promise((resolve) => { nested.port2.addEventListener('message', (event) => { if ((event as MessageEvent).data === 'hello nested') resolve('hello nested') }) })
    nested.port2.start()
    root.portOf(100)?.postMessage('hello nested')
    expect(await arrived).toBe('hello nested')
    link.unregister(100)
    await vi.waitFor(() => { expect(root.portOf(100)).toBeUndefined() })
    root.unregister(1)
  })

  it('has the root give a nested thread it learns of a block of ids over that thread\'s own port', async () => {
    const root = threadHub()
    const control = new MessageChannel()
    root.register(1, control.port1)
    delete holder[THREAD_HUB_SYMBOL]
    const link = installLinkHub(globalThis, control.port2, { idBlock: { next: 100, end: 200 } })
    const nested = new MessageChannel()
    const given = new Promise<unknown>((resolve) => { nested.port2.addEventListener('message', (event) => { resolve((event as MessageEvent).data) }, { once: true }) })
    nested.port2.start()
    link.register(100, nested.port1)
    expect(await given).toEqual({ type: 'ids', block: { next: NESTED_ID_BASE, end: NESTED_ID_BASE + NESTED_ID_BLOCK } })
    link.unregister(100)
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

describe('the working directory', () => {
  /** A realm whose `process` is the shim's: its `reallyExit` holds the host the hub hooks. */
  function shimProcess (directory: { value: string }): { directoryChanged?: (directory: string) => void } {
    const host: { directoryChanged?: (directory: string) => void } = {}
    const reallyExit = Object.assign(() => {}, { [Symbol.for('orivon.process.host')]: host })
    vi.stubGlobal('process', Object.assign(Object.create(process) as object, { reallyExit, cwd: () => directory.value }))
    return host
  }

  async function received (port: MessagePort, count: number): Promise<unknown[]> {
    const seen: unknown[] = []
    port.addEventListener('message', (event) => { seen.push((event as MessageEvent).data) })
    port.start()
    await vi.waitFor(() => { expect(seen.length).toBeGreaterThanOrEqual(count) })
    return seen
  }

  it('tells a thread it files the directory the process is in, and each directory the process moves to after', async () => {
    const directory = { value: '/orivon/app/sub' }
    const host = shimProcess(directory)
    const hub = threadHub()
    const first = new MessageChannel()
    hub.register(1, first.port1)
    const seen = received(first.port2, 2)
    directory.value = '/orivon/app/other'
    host.directoryChanged?.('/orivon/app/other')
    expect(await seen).toEqual([{ type: 'chdir', cwd: '/orivon/app/sub' }, { type: 'chdir', cwd: '/orivon/app/other' }])
    hub.unregister(1)
  })

  it('tells every thread it holds, and none it no longer holds', async () => {
    const directory = { value: '/orivon/app' }
    const host = shimProcess(directory)
    const hub = threadHub()
    const a = new MessageChannel()
    const b = new MessageChannel()
    hub.register(1, a.port1)
    hub.register(2, b.port1)
    const forA = received(a.port2, 2)
    const forB = received(b.port2, 1)
    hub.unregister(2)
    host.directoryChanged?.('/orivon/app/x')
    expect((await forA).at(-1)).toEqual({ type: 'chdir', cwd: '/orivon/app/x' })
    expect(await forB).toEqual([{ type: 'chdir', cwd: '/orivon/app' }])
    hub.unregister(1)
  })

  it('says nothing where the realm\'s process is not the shim\'s', async () => {
    const hub = threadHub()
    const { port1, port2 } = new MessageChannel()
    const seen: unknown[] = []
    port2.addEventListener('message', (event) => { seen.push((event as MessageEvent).data) })
    port2.start()
    hub.register(1, port1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(seen).toEqual([])
    hub.unregister(1)
  })

  it('hands a thread only the directories a chdir message names, and ignores every other message', async () => {
    const { port1, port2 } = new MessageChannel()
    const directories: string[] = []
    followDirectory(port2, (directory) => { directories.push(directory) })
    port1.postMessage({ type: 'worker-message' })
    port1.postMessage({ type: 'chdir', cwd: 5 })
    port1.postMessage({ type: 'chdir', cwd: '/orivon/app/y' })
    await vi.waitFor(() => { expect(directories).toEqual(['/orivon/app/y']) })
    port1.close()
  })
})
