// The instance lock of two tabs of a site, over one Web Lock manager and one channel, and `app` over it.

import { describe, expect, it, vi } from 'vitest'
import { createInstanceLock } from '../instance-lock.js'
import type { RealmGlobal } from '../seams.js'
import { realPage } from './support/real-page.js'

/** The Web Locks of one origin, `ifAvailable` only, and its broadcast channel. */
function origin (): () => Partial<RealmGlobal> {
  const held = new Set<string>()
  const channels = new Set<{ name: string, onmessage: ((event: { data: unknown }) => void) | null }>()
  class Channel {
    onmessage: ((event: { data: unknown }) => void) | null = null
    constructor (readonly name: string) { channels.add(this) }
    postMessage (data: unknown): void {
      for (const other of channels) if (other !== this) setImmediate(() => { other.onmessage?.({ data: structuredClone(data) }) })
    }

    close (): void { channels.delete(this) }
  }
  const locks = {
    request: async (name: string, _options: object, run: (lock: unknown) => unknown): Promise<void> => {
      if (held.has(name)) { await run(null); return }
      held.add(name)
      await run({ name })
      held.delete(name)
    }
  }
  return () => ({ navigator: { locks }, BroadcastChannel: Channel, process: { argv: ['electron', '.', '--open'], cwd: () => '/orivon/app' } } as unknown as Partial<RealmGlobal>)
}

const wait = async (ms: number): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, ms) }) }

async function start (global: Partial<RealmGlobal>): Promise<any> {
  const { electron } = realPage(global)
  const { app } = electron as any
  await app.whenReady()
  return app
}

describe('the single instance lock', () => {
  it('the first tab holds it and hears the second, which gets false', async () => {
    const tabOf = origin()
    const first = await start(tabOf())
    const heard = vi.fn()
    first.on('second-instance', heard)
    expect(first.hasSingleInstanceLock()).toBe(false)
    expect(first.requestSingleInstanceLock()).toBe(true)

    const second = await start(tabOf())
    expect(second.requestSingleInstanceLock({ file: 'a.txt' })).toBe(false)
    expect(second.hasSingleInstanceLock()).toBe(false)
    await wait(20)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(heard.mock.calls[0]?.slice(1)).toEqual([['electron', '.', '--open'], '/orivon/app', { file: 'a.txt' }])
  })

  it('a released lock goes to the next tab', async () => {
    const tabOf = origin()
    const first = await start(tabOf())
    expect(first.requestSingleInstanceLock()).toBe(true)
    first.releaseSingleInstanceLock()
    expect(first.hasSingleInstanceLock()).toBe(false)
    await wait(20)
    const second = await start(tabOf())
    expect(second.requestSingleInstanceLock()).toBe(true)
  })

  it('asking again after a release is refused while another tab holds it, and granted when it is free', async () => {
    const tabOf = origin()
    const first = await start(tabOf())
    first.requestSingleInstanceLock()
    first.releaseSingleInstanceLock()
    expect(first.requestSingleInstanceLock()).toBe(true)
    first.releaseSingleInstanceLock()
    await wait(20)
    const second = await start(tabOf())
    const heard = vi.fn()
    second.on('second-instance', heard)
    expect(second.requestSingleInstanceLock()).toBe(true)
    await wait(20)
    expect(first.requestSingleInstanceLock()).toBe(false)
    expect(first.hasSingleInstanceLock()).toBe(false)
    await wait(20)
    expect(heard).toHaveBeenCalledTimes(1)
    second.releaseSingleInstanceLock()
    await wait(20)
    expect(first.requestSingleInstanceLock()).toBe(true)
  })

  it.each([0, 60, 120, 400])('keeps the lock another tab gave back, however often it asked before, %i ms after its last refusal', async (after) => {
    const tabOf = origin()
    const first = await start(tabOf())
    for (let turn = 0; turn < 3; turn++) {
      expect(first.requestSingleInstanceLock()).toBe(true)
      first.releaseSingleInstanceLock()
    }
    const second = await start(tabOf())
    expect(second.requestSingleInstanceLock()).toBe(true)
    await wait(20)
    expect(first.requestSingleInstanceLock()).toBe(false)
    second.releaseSingleInstanceLock()
    await wait(after)
    await wait(20)
    for (let turn = 0; turn < 4; turn++) {
      expect(first.requestSingleInstanceLock()).toBe(true)
      await wait(60)
    }
  })

  it('a refused tab that releases and asks again is still refused', async () => {
    const tabOf = origin()
    const first = await start(tabOf())
    first.requestSingleInstanceLock()
    const second = await start(tabOf())
    expect(second.requestSingleInstanceLock()).toBe(false)
    second.releaseSingleInstanceLock()
    expect(second.requestSingleInstanceLock()).toBe(false)
    await wait(500)
    expect(second.hasSingleInstanceLock()).toBe(false)
  })

  it('a tab that never asks is told nothing, and one that asks it to take over is obeyed', async () => {
    const tabOf = origin()
    const first = createInstanceLock(tabOf() as RealmGlobal)
    await first.acquire()
    const quit = vi.fn()
    first.listen(() => {}, quit)
    const second = createInstanceLock(tabOf() as RealmGlobal)
    await second.acquire()
    expect([first.held(), second.held()]).toEqual([true, false])
    second.takeOver()
    await wait(20)
    expect(quit).toHaveBeenCalledTimes(1)
  })

  it('a realm with no locks is the one instance', async () => {
    const lock = createInstanceLock({} as RealmGlobal)
    await lock.acquire()
    expect(lock.held()).toBe(true)
  })
})
