// One start of the computer for every program of a visit: the first page's, handed to the realms it starts, and to the site's other pages.

import { afterEach, describe, expect, it, vi } from 'vitest'

/** Web Locks of one origin, shared by the pages of a test. */
function origin (): { locks: Pick<LockManager, 'request' | 'query'>, close: (name: RegExp) => void } {
  const held = new Set<string>()
  const waiting = new Map<string, Promise<unknown>>()
  const request = async (name: string, ...rest: unknown[]): Promise<unknown> => {
    const run = rest.at(-1) as (lock: unknown) => Promise<unknown>
    const shared = (rest[0] as { mode?: string }).mode === 'shared'
    const turn = (shared ? Promise.resolve() : waiting.get(name) ?? Promise.resolve()).then(async () => {
      held.add(name)
      try { return await run({ name }) } finally { held.delete(name) }
    })
    if (!shared) waiting.set(name, turn)
    return await turn
  }
  return {
    locks: { request, query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }) } as never,
    close: (name) => { for (const each of held) if (name.test(each)) held.delete(each) }
  }
}

/** A realm: a copy of the module, on a global of its own. */
async function realm (): Promise<typeof import('../computer-start.js')> {
  vi.resetModules()
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.computer-start')]
  return await import('../computer-start.js')
}

afterEach(() => { vi.resetModules() })

describe('when the computer started', () => {
  it('is a second before the page, and does not move', async () => {
    const { locks } = origin()
    const page = await realm()
    const started = await page.computerStarted(locks)
    expect(started).toBe(performance.timeOrigin - 1000)
    expect(await page.computerStarted(locks)).toBe(started)
    expect(page.startedNow()).toBe(started)
  })

  it('is one number for the pages that are open at once, and for those opened while one of them is', async () => {
    const { locks, close } = origin()
    const first = await realm()
    first.tellStarted(1000)
    // Told, it holds nothing: a page that asks finds only what pages say.
    expect(await first.computerStarted(locks)).toBe(1000)
    const older = await realm()
    const started = await older.computerStarted(locks)
    void locks.request('orivon.wasix.started:5', { mode: 'shared' }, async () => { await new Promise(() => {}) })
    const newer = await realm()
    expect(await newer.computerStarted(locks)).toBe(5)
    close(/:5$/)
    // The one it was taken from is gone; the page that took it says it on.
    void locks.request('orivon.wasix.started:5', { mode: 'shared' }, async () => { await new Promise(() => {}) })
    expect(await (await realm()).computerStarted(locks)).toBe(5)
    expect(started).toBeGreaterThan(5)
  })

  it('is what the realm that started this one says', async () => {
    const child = await realm()
    child.tellStarted(1234)
    child.tellStarted(9999)
    expect(child.startedNow()).toBe(1234)
    expect(await child.computerStarted(origin().locks)).toBe(1234)
  })

  it('is the page\'s own where the browser does not answer', async () => {
    const page = await realm()
    const silent = { request: async () => await new Promise(() => {}), query: async () => await new Promise(() => {}) }
    expect(await page.computerStarted(silent as never)).toBe(performance.timeOrigin - 1000)
  })
})
