// Evaluating `domain` changes nothing: the shared runtime loads every module as every app starts, and Node's module,
// which wraps every timer, takes the capture callback and flips `EventEmitter.usingDomains` as it loads, would do all of it
// to an app that never asked. Everything is done by the first `Domain`, and an app that took the capture callback first
// hears Node's error from it.

import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { withPage } from './domain-support.js'

describe('evaluating domain', () => {
  it('leaves the emitter, process, the hooks and the timers as they were', async () => {
    await withPage(async (page) => {
      const { EventEmitter } = await import('../events.js')
      const registry = await import('../async-hooks-registry.js')
      const g = globalThis as unknown as Record<string, unknown>
      const before = {
        usingDomains: EventEmitter.usingDomains,
        init: EventEmitter.init,
        emit: EventEmitter.prototype.emit,
        domain: page.process.domain,
        capture: page.process.setUncaughtExceptionCaptureCallback,
        newListener: page.process.listenerCount('newListener'),
        removeListener: page.process.listenerCount('removeListener'),
        setTimeout: g.setTimeout,
        setImmediate: g.setImmediate,
        queueMicrotask: g.queueMicrotask,
        nextTick: page.process.nextTick,
        descriptor: Object.getOwnPropertyDescriptor(page.process, 'domain')
      }
      expect(before.usingDomains).toBe(false)
      expect(before.domain).toBeNull()
      const domain = await import('../domain.js')
      expect(registry.hooksEnabled()).toBe(false)
      expect(registry.hasHooks('init')).toBe(false)
      expect(EventEmitter.usingDomains).toBe(before.usingDomains)
      expect(EventEmitter.init).toBe(before.init)
      expect(EventEmitter.prototype.emit).toBe(before.emit)
      expect(page.process.domain).toBe(before.domain)
      expect(Object.getOwnPropertyDescriptor(page.process, 'domain')).toEqual(before.descriptor)
      expect(page.process.setUncaughtExceptionCaptureCallback).toBe(before.capture)
      expect(page.process.hasUncaughtExceptionCaptureCallback()).toBe(false)
      expect(page.process.listenerCount('newListener')).toBe(before.newListener)
      expect(page.process.listenerCount('removeListener')).toBe(before.removeListener)
      expect(g.setTimeout).toBe(before.setTimeout)
      expect(g.setImmediate).toBe(before.setImmediate)
      expect(g.queueMicrotask).toBe(before.queueMicrotask)
      expect(page.process.nextTick).toBe(before.nextTick)
      expect(domain.default.active).toBeNull()
      expect(domain.default._stack).toEqual([])
      expect(domain._stack).toBe(domain.default._stack)
      expect(domain.active).toBeNull()
    })
  })

  it('does it all when the first Domain is made, once', async () => {
    await withPage(async (page) => {
      const { EventEmitter } = await import('../events.js')
      const registry = await import('../async-hooks-registry.js')
      const domain = await import('../domain.js')
      const capture = page.process.setUncaughtExceptionCaptureCallback
      const listeners = { newListener: page.process.listenerCount('newListener'), removeListener: page.process.listenerCount('removeListener') }
      const first = domain.create()
      expect(EventEmitter.usingDomains).toBe(true)
      expect(registry.hooksEnabled()).toBe(true)
      expect(page.process.setUncaughtExceptionCaptureCallback).not.toBe(capture)
      expect(page.process.listenerCount('newListener')).toBe(listeners.newListener + 1)
      expect(page.process.listenerCount('removeListener')).toBe(listeners.removeListener + 1)
      const emit = EventEmitter.prototype.emit
      const init = EventEmitter.init
      const second = new domain.Domain()
      expect(EventEmitter.prototype.emit).toBe(emit)
      expect(EventEmitter.init).toBe(init)
      expect(page.process.listenerCount('newListener')).toBe(listeners.newListener + 1)
      expect(first).not.toBe(second)
      // `active` and `_stack` of the namespace and of the default export follow the domain that is entered.
      first.enter()
      expect(domain.active).toBe(first)
      expect(domain.default.active).toBe(first)
      expect(domain._stack).toEqual([first])
      expect(domain.default._stack).toBe(domain._stack)
      expect(page.process.domain).toBe(first)
      first.exit()
      expect(domain.active).toBeUndefined()
      expect(domain.default.active).toBeUndefined()
    })
  })

  it('a domain nobody uses wraps no timer', async () => {
    await withPage(async (page) => {
      const domain = await import('../domain.js')
      const g = globalThis as unknown as Record<string, unknown>
      const before = { setTimeout: g.setTimeout, nextTick: page.process.nextTick }
      expect(domain.default.Domain).toBeTypeOf('function')
      expect(g.setTimeout).toBe(before.setTimeout)
      expect(page.process.nextTick).toBe(before.nextTick)
    })
  })
})

describe('the first Domain, with the capture callback already taken', () => {
  it('throws what Node\'s require throws, and installs nothing', async () => {
    const node = spawnSync(process.execPath, ['-e', "process.setUncaughtExceptionCaptureCallback(() => {}); try { require('domain') } catch (e) { console.log(JSON.stringify([e.name, e.code, e.message, String(e), e.stack.split('\\n')[0]])) }"], { encoding: 'utf8' })
    await withPage(async (page) => {
      const { EventEmitter } = await import('../events.js')
      const registry = await import('../async-hooks-registry.js')
      const domain = await import('../domain.js')
      page.process.setUncaughtExceptionCaptureCallback(() => {})
      let thrown: (Error & { code?: string }) | undefined
      try { domain.create() } catch (error) { thrown = error as Error }
      expect([thrown?.name, thrown?.code, thrown?.message, String(thrown), thrown?.stack?.split('\n')[0]]).toEqual(JSON.parse(node.stdout))
      expect(EventEmitter.usingDomains).toBe(false)
      expect(registry.hooksEnabled()).toBe(false)
      // Once the app lets go of the callback, a domain can be made.
      page.process.setUncaughtExceptionCaptureCallback(null)
      expect(() => domain.create()).not.toThrow()
      expect(EventEmitter.usingDomains).toBe(true)
    })
  })
})
