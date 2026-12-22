// A throw the page reports itself (a timer callback, a DOM or `MessagePort` listener, a script) never goes through
// `process._fatalException`, where Node ends every domain a throw left entered. The page's `error` event does it here, so no
// domain outlives an uncaught throw: the next uncaught error of a tick or an immediate is the program's, not the domain's.
// The page is a fake global that records the `error` listeners and a test that fires them as the engine does, over the
// timer callbacks a test runs by hand; Node runs the same program beside it.

import { afterEach, describe, expect, it } from 'vitest'
import { inNode, withPage } from './domain-support.js'

type Listener = (event: { type: string, target?: unknown, error?: unknown }) => void

/** `addEventListener` on the global object, as a window has it, and what a page's engine does when a callback throws. */
function fakeWindow (): { fire: (error: unknown, target?: unknown) => void, count: () => number } {
  const listeners: Array<{ type: string, listener: Listener, capture: boolean }> = []
  ;(globalThis as Record<string, unknown>).addEventListener = (type: string, listener: Listener, capture: boolean) => { listeners.push({ type, listener, capture }) }
  return {
    fire: (error, target = globalThis) => { for (const entry of listeners) if (entry.type === 'error') entry.listener({ type: 'error', target, error }) },
    count: () => listeners.filter((entry) => entry.type === 'error' && entry.capture).length
  }
}

afterEach(() => { delete (globalThis as Record<string, unknown>).addEventListener })

describe('a domain a throw left entered, in the page', () => {
  it('takes a throw of d.run inside a timer callback, so a later uncaught error is the program\'s, as in Node', async () => {
    const node = inNode(`
      const d = domain.create()
      d.on('error', (e) => log('D took', e.message))
      setTimeout(() => d.run(() => { throw new Error('a') }), 0)
      setTimeout(() => { log('active later', domain.active === d, domain._stack.length); process.nextTick(() => { throw new Error('b') }) }, 60)`)
    expect(node.log).toEqual(['D took a', 'active later false 0'])
    expect(node.crashes).toEqual(['b'])

    const page = fakeWindow()
    const callbacks: Array<() => void> = []
    const heard: string[] = []
    const seen: unknown[] = []
    const crashes = await withPage(async (host) => {
      const domain = (await import('../domain.js')).default
      const d = domain.create()
      d.on('error', (e: Error) => heard.push(e.message))
      expect(page.count()).toBe(1)
      globalThis.setTimeout(() => { d.run(() => { throw new Error('a') }) }, 1)
      let thrown: unknown
      try { callbacks.at(-1)?.() } catch (e) { thrown = e }
      // The domain's handler took it, as Node's does: nothing is left for the page to report.
      expect(thrown).toBeUndefined()
      seen.push('before', domain.active === d, domain._stack.length)
      seen.push('after it', domain.active, domain._stack.length, host.process.domain, host.process.hasUncaughtExceptionCaptureCallback())
      ;(host.process as unknown as { nextTick: (callback: () => void) => void }).nextTick(() => { throw new Error('b') })
      return host.crashes
    }, 20, { setTimeout: (callback: () => void) => callbacks.push(callback), clearTimeout: () => {} })
    expect(seen).toEqual(['before', false, 0, 'after it', null, 0, null, false])
    expect(heard).toEqual(['a'])
    expect(crashes).toEqual(['b'])
  }, 60_000)

  it('stays entered when the event is a resource failing to load, which is no uncaught error', async () => {
    const page = fakeWindow()
    await withPage(async () => {
      const domain = (await import('../domain.js')).default
      const d = domain.create()
      d.enter()
      page.fire(new Error('img'), { tagName: 'IMG' })
      expect(domain.active).toBe(d)
      expect(domain._stack).toEqual([d])
      page.fire(new Error('thrown at the page'))
      expect(domain._stack).toEqual([])
    })
  })

  it('needs no window: a page that has no addEventListener creates a domain as before', async () => {
    await withPage(async () => {
      const domain = (await import('../domain.js')).default
      const d = domain.create()
      d.run(() => { expect(domain.active).toBe(d) })
      expect(domain._stack).toEqual([])
    })
  })
})
