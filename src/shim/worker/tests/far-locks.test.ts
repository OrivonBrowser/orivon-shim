// A lock of a file between the browser's session partitions: the page's, where its own Workers' kernels run, and the child
// host's. Each has Web Locks of its own (a fake manager each); the bridge between them is a message port, as in the browser.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostLocks } from '../../child-process/host-locks.js'
import { fakeLocks, type FakeLocks } from '../../wasix/tests/support/fake-locks.js'
import { WebHold } from '../../wasix/kernel/lock-holds.js'
import { locksAtHome, locksOfBoth, serveHostLocks, type FarLocks } from '../far-locks.js'
import { createOrivonClient } from '../orivon-client.js'
import { serveOrivon } from '../orivon-server.js'
import type { FromWorker, WorkerLike } from '../protocol.js'
import { FAR_LOCKS } from '../symbols.js'

const NAME = 'orivon.wasix.lock:db'
const ports: MessagePort[] = []
afterEach(() => { for (const port of ports.splice(0)) port.close() })

/** The page's connection to a host whose locks are `far`'s. `breaks` ends it as a lost host does. */
function bridge (far: FakeLocks, starts = { count: 0 }): { connect: () => WorkerLike, breaks: () => void } {
  let current: { port: MessagePort, worker: WorkerLike } | undefined
  return {
    connect: () => {
      starts.count++
      const { port1, port2 } = new MessageChannel()
      ports.push(port1, port2)
      const worker: WorkerLike = { onmessage: null, onerror: null, postMessage: (message) => { port1.postMessage(message) }, terminate: () => { port1.close() } }
      port1.onmessage = (event) => { worker.onmessage?.(event as MessageEvent<FromWorker>) }
      serveHostLocks(port2, far.manager)
      current = { port: port1, worker }
      return worker
    },
    breaks: () => {
      current?.port.close()
      current?.worker.onmessage?.({ data: { type: 'failed', error: { name: 'Error', message: 'gone' } } } as MessageEvent<FromWorker>)
    }
  }
}

/** A Worker of the page, `deep` Workers down, that asks the page through each one's server. */
function below (take: FarLocks | undefined, deep = 1): { locks: FarLocks, end: () => Promise<void> } {
  let orivon: object = {}
  let given = take
  const ends: Array<() => Promise<void>> = []
  for (let at = 0; at < deep; at++) {
    const { port1, port2 } = new MessageChannel()
    ports.push(port1, port2)
    const server = serveOrivon(port1, orivon, undefined, undefined, undefined, given)
    ends.unshift(async () => { await server.dispose() })
    orivon = createOrivonClient(port2)
    given = undefined
  }
  return { locks: (orivon as { [FAR_LOCKS]: FarLocks })[FAR_LOCKS], end: async () => { for (const end of ends) await end() } }
}

/** A program of the host asks for the file's lock. */
const serveWanted = async (far: FakeLocks): Promise<unknown> => await locksOfBoth(far.manager, locksAtHome)?.request(NAME, { ifAvailable: true }, async () => {})

const hold = (manager: ReturnType<typeof locksOfBoth>): WebHold => new WebHold(manager as LockManager, NAME, () => {})

describe('a file lock across partitions', () => {
  it.each([1, 3])('excludes a kernel in the host from one in the page, both ways (%i Workers down)', async (deep) => {
    const near = fakeLocks()
    const far = fakeLocks()
    const page = below(new HostLocks(bridge(far).connect), deep)
    const here = hold(locksOfBoth(near.manager, page.locks))
    const there = hold(locksOfBoth(far.manager, below(locksAtHome).locks))

    expect(await here.takeIfFree()).toBe(true)
    expect(await there.takeIfFree()).toBe(false)
    here.letGo()
    await here.released
    expect(await there.takeIfFree()).toBe(true)
    expect(await here.takeIfFree()).toBe(false)
    expect(near.held()).toEqual([])

    // One that waits has its turn once the other is done.
    here.want()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(here.held).toBe(false)
    there.letGo()
    await vi.waitFor(() => { expect(here.held).toBe(true) })
    expect(await there.takeIfFree()).toBe(false)
  })

  it('is asked for once by a program that takes it again and again, and yielded to whoever wants it', async () => {
    const near = fakeLocks()
    const far = fakeLocks()
    let asked = 0
    const counted = { ...far, manager: { request: (async (...args: Parameters<typeof far.manager.request>) => { asked++; return await far.manager.request(...args) }) as unknown as typeof far.manager.request } }
    const page = new HostLocks(bridge(counted).connect)
    const { locks } = below(page)
    const again = async (): Promise<void> => {
      const here = hold(locksOfBoth(near.manager, locks))
      expect(await here.takeIfFree()).toBe(true)
      here.letGo()
      await here.released
    }
    for (let round = 0; round < 20; round++) await again()
    expect(asked).toBe(1)
    // Kept for nobody, and had at once by a kernel in the host.
    expect(far.held()).toEqual([NAME])
    const there = hold(locksOfBoth(far.manager, below(locksAtHome).locks))
    expect(await there.takeIfFree()).toBe(true)
    there.letGo()
    await there.released
    await again()
    // Another page's program has it as fast.
    const other = hold(locksOfBoth(fakeLocks().manager, below(new HostLocks(bridge(far).connect)).locks))
    expect(await other.takeIfFree()).toBe(true)
    other.letGo()
    await other.released
    await again()
    // Given back before the page's thread is held, and by itself.
    page.letGoKept()
    await vi.waitFor(() => { expect(far.held()).toEqual([]) }, { timeout: 60 })
    await again()
    await vi.waitFor(() => { expect(far.held()).toEqual([]) }, { timeout: 1000 })
  })

  it('goes with the Worker that held it, and one that waited is not left in the queue', async () => {
    const far = fakeLocks()
    const take = new HostLocks(bridge(far).connect)
    const one = below(take)
    const two = below(take)
    const first = hold(locksOfBoth(fakeLocks().manager, one.locks))
    const second = hold(locksOfBoth(fakeLocks().manager, two.locks))
    expect(await first.takeIfFree()).toBe(true)
    second.want()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await two.end()
    await one.end()
    await vi.waitFor(() => { expect(far.held()).toEqual([]) })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(far.held()).toEqual([])
  })

  it('stops waiting when it is taken back', async () => {
    const far = fakeLocks()
    const there = hold(far.manager)
    expect(await there.takeIfFree()).toBe(true)
    const near = fakeLocks()
    const here = hold(locksOfBoth(near.manager, below(new HostLocks(bridge(far).connect)).locks))
    here.want()
    await new Promise((resolve) => setTimeout(resolve, 20))
    here.letGo()
    await here.released
    expect(near.held()).toEqual([])
    there.letGo()
    await there.released
    expect(await there.takeIfFree()).toBe(true)
  })

  it('is asked for again of the host that comes after one that was lost', async () => {
    const far = fakeLocks()
    const starts = { count: 0 }
    const { connect, breaks } = bridge(far, starts)
    const here = hold(locksOfBoth(fakeLocks().manager, below(new HostLocks(connect)).locks))
    expect(await here.takeIfFree()).toBe(true)
    breaks()
    await vi.waitFor(() => { expect(starts.count).toBe(2); expect(far.held()).toEqual([NAME]) })
    here.letGo()
    await here.released
    await vi.waitFor(() => { expect(far.held()).toEqual([]) })
  })

  it('is asked for again where the way to the lost host still answers first', async () => {
    const lost = fakeLocks()
    const next = fakeLocks()
    const [first, second] = [bridge(lost), bridge(next)]
    let connections = 0
    const locks = new HostLocks(() => {
      connections += 1
      if (connections === 1) return first.connect()
      if (connections > 3) return second.connect()
      const worker: WorkerLike = { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => {} }
      queueMicrotask(() => { worker.onmessage?.({ data: { type: 'failed', error: { name: 'Error', message: 'gone' } } } as MessageEvent<FromWorker>) })
      return worker
    })
    const here = hold(locksOfBoth(fakeLocks().manager, locks))
    const there = hold(locksOfBoth(next.manager, locksAtHome))
    expect(await here.takeIfFree()).toBe(true)
    first.breaks()
    await vi.waitFor(() => { expect(connections).toBe(4) })
    await vi.waitFor(() => { expect(next.held()).toEqual([NAME]) })
    expect(await there.takeIfFree()).toBe(false)
    here.letGo()
    await here.released
    await vi.waitFor(async () => { expect(await there.takeIfFree()).toBe(true) })
  })

  it('that is given back while no host is there does not hold its program up', async () => {
    const far = fakeLocks()
    const real = bridge(far)
    let connections = 0
    const locks = new HostLocks(() => {
      connections += 1
      if (connections !== 2) return real.connect()
      const worker: WorkerLike = { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => {} }
      queueMicrotask(() => { worker.onmessage?.({ data: { type: 'failed', error: { name: 'Error', message: 'gone' } } } as MessageEvent<FromWorker>) })
      return worker
    })
    const lock = await locks.take(NAME, false)
    if (typeof lock === 'string') throw new Error(lock)
    const other = await locks.take(`${NAME}2`, false)
    if (typeof other === 'string') throw new Error(other)
    // One another wants is given back at once, and not kept for a moment.
    void serveWanted(far)
    await new Promise((resolve) => setTimeout(resolve, 20))
    real.breaks()
    await new Promise((resolve) => setTimeout(resolve, 2))
    await Promise.race([lock.close(), new Promise((_resolve, reject) => setTimeout(() => { reject(new Error('held up')) }, 1000))])
    expect(connections).toBeGreaterThan(1)
  })

  it('is the page\'s alone where no host answers, or the host does not know it', async () => {
    const starts = { count: 0 }
    const refusing = (): WorkerLike => {
      starts.count++
      const worker: WorkerLike = { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => {} }
      queueMicrotask(() => { worker.onmessage?.({ data: { type: 'failed', error: { name: 'Error', message: "a forked module must be on the app's own origin" } } } as MessageEvent<FromWorker>) })
      return worker
    }
    const near = fakeLocks()
    const { locks: far } = below(new HostLocks(refusing))
    for (let round = 0; round < 3; round++) {
      const here = hold(locksOfBoth(near.manager, far))
      expect(await here.takeIfFree()).toBe(true)
      expect(near.held()).toEqual([NAME])
      here.letGo()
      await here.released
    }
    expect(starts.count).toBe(1)
  })

  it('reaches no lock but a file\'s', async () => {
    const { locks: far } = below(new HostLocks(bridge(fakeLocks()).connect))
    await expect(far.take('orivon.net.server:1', false)).rejects.toThrow('no such lock')
  })
})
