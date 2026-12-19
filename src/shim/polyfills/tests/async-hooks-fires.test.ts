// `createHook` tells an enabled hook about the resources the shim can see: an `AsyncResource` and what a page's timer
// functions schedule (`Timeout`, `Immediate`, `TickObject`, `Microtask`), as Node does. Each scenario below runs under
// Node's `async_hooks` and under the shim's, and the two lists of events read the same. A native promise, an `await`
// and every I/O resource are never reported by the shim, which Node does report: that is the difference the
// `createHook` row names.

import nodeHooks from 'node:async_hooks'
import { afterEach, describe, expect, it } from 'vitest'
import shimHooks, { AsyncResource, createHook } from '../async-hooks.js'
import { destroysCameLast, recordEvents, summary, withoutPromises, type HooksModule } from './async-hook-events.js'

type HooksModuleWithResource = HooksModule & { AsyncResource: ResourceClass }

const node = nodeHooks as unknown as HooksModule
const shim = shimHooks as unknown as HooksModule

/** What both `AsyncResource` classes share, so a scenario can run over either: `new Resource(...)` is Node's under Node's run and the shim's under the shim's. */
interface ResourceClass {
  new (type: string, options?: number | { triggerAsyncId?: number, requireManualDestroy?: boolean }): {
    runInAsyncScope: (fn: () => void) => void
    emitDestroy: () => unknown
    bind: (fn: () => void) => () => void
  }
  bind: (fn: () => void, type?: string) => () => void
}

/** The resources an app makes itself: nested scopes, a throw inside one, an explicit trigger, destroy called twice, bind. */
function resources (Resource: ResourceClass): () => void {
  return () => {
    const outer = new Resource('probe-outer')
    outer.runInAsyncScope(() => {
      const inner = new Resource('probe-inner', { requireManualDestroy: true })
      inner.runInAsyncScope(() => {})
      try { inner.runInAsyncScope(() => { throw new Error('boom') }) } catch {}
      inner.emitDestroy()
      inner.emitDestroy()
    })
    outer.emitDestroy()
    outer.emitDestroy()
    new Resource('probe-trigger', { triggerAsyncId: 5 }).emitDestroy()
    new Resource('probe-number', 7).emitDestroy()
    // A bound callback is a scope of its resource each time it is called, and a static bind makes the resource.
    const bound = outer.bind(() => { new Resource('probe-in-bound').emitDestroy() })
    bound()
    bound()
    const made = Resource.bind(function probeStatic () {}, 'probe-static')
    made()
    Resource.bind(function probeNamed () {})()
    new Resource('probe-nested-bound').runInAsyncScope(() => { outer.bind(() => {})() })
  }
}

/**
 * Every timer function of a page, a callback that schedules more, a clear before the call and one inside it. The
 * timers wait 20 ms so every immediate, which the loop runs first, is over before any of them: the order is Node's own.
 */
function timers (): void {
  setTimeout((a: string, b: string) => { events.push(`timeout ${a}${b}`); setTimeout(() => { events.push('nested timeout') }, 20) }, 20, 'x', 'y')
  let ticks = 0
  const interval = setInterval(() => { events.push(`interval ${++ticks}`); if (ticks === 2) clearInterval(interval) }, 20)
  setImmediate((value: string) => { events.push(`immediate ${value}`); setImmediate(() => { events.push('nested immediate') }) }, 'v')
  clearTimeout(setTimeout(() => { events.push('never: cleared timeout') }, 20))
  clearImmediate(setImmediate(() => { events.push('never: cleared immediate') }))
}

/** Ticks and microtasks, one inside another, with arguments. */
function ticks (): void {
  process.nextTick((a: number, b: number) => {
    events.push(`tick ${a + b}`)
    queueMicrotask(() => { events.push('microtask in tick'); process.nextTick(() => { events.push('tick in microtask') }) })
  }, 1, 2)
  queueMicrotask(() => { events.push('microtask') })
}

const events: string[] = []
const live: Array<{ disable: () => unknown }> = []
afterEach(() => {
  for (const hook of live.splice(0)) hook.disable()
  events.length = 0
})

async function both (scenario: (Resource: ResourceClass) => () => void): Promise<{ shimList: string[], nodeList: string[], shimRan: string[], nodeRan: string[] }> {
  const nodeList = await recordEvents(node, scenario(nodeHooks.AsyncResource as unknown as ResourceClass))
  const nodeRan = events.splice(0)
  const shimList = await recordEvents(shim, scenario(AsyncResource as unknown as ResourceClass))
  const shimRan = events.splice(0)
  return { shimList, nodeList, shimRan, nodeRan }
}

describe('async_hooks.createHook over AsyncResource', () => {
  it('tells init, before, after and destroy as Node does, nested, after a throw and for destroy called twice', async () => {
    const { shimList, nodeList } = await both(resources)
    expect(shimList).toEqual(nodeList)
    expect(shimList.filter((line) => line.startsWith('destroy'))).toHaveLength(nodeList.filter((line) => line.startsWith('destroy')).length)
    expect(shimList.filter((line) => line.startsWith('init')).map((line) => line.split(' ')[1])).toContain('probe-static')
    expect(shimList.filter((line) => line.startsWith('init')).map((line) => line.split(' ')[1])).toContain('probeNamed')
  })

  it('tells destroy after the call that ended the resource, never inside it, for emitDestroy and for a cleared timer', async () => {
    for (const module of [nodeHooks, shimHooks] as unknown as HooksModuleWithResource[]) {
      const heard: string[] = []
      const mine = new Set<number>()
      let making = true
      const hook = module.createHook({
        init (id, type) { if (making) { mine.add(id); heard.push(`init ${type}`) } },
        destroy (id) { if (mine.has(id)) heard.push('destroy') }
      }).enable()
      live.push(hook)
      new module.AsyncResource('probe').emitDestroy()
      clearTimeout(setTimeout(() => {}, 1000))
      making = false
      expect(heard).toEqual(['init probe', 'init Timeout'])
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(heard).toEqual(['init probe', 'init Timeout', 'destroy', 'destroy'])
      hook.disable()
    }
  })
})

describe('async_hooks.createHook over the timer functions', () => {
  it('reports a Timeout, an Immediate, a TickObject and a Microtask as Node does', async () => {
    const { shimList, nodeList, shimRan, nodeRan } = await both(() => () => { timers(); ticks() })
    expect(shimRan).toEqual(nodeRan)
    // Node's `destroy` comes from a later turn of its event loop and the shim's from a microtask after the callback: the
    // events and each resource's own life read the same, and a resource is destroyed only after its last callback.
    expect(summary(withoutPromises(shimList))).toEqual(summary(withoutPromises(nodeList)))
    expect(destroysCameLast(shimList)).toBe(true)
    expect(shimList.filter((line) => line.startsWith('destroy'))).toHaveLength(nodeList.filter((line) => line.startsWith('destroy')).length)
    const types = shimList.filter((line) => line.startsWith('init')).map((line) => line.split(' ')[1])
    expect(new Set(types)).toEqual(new Set(['Timeout', 'Immediate', 'TickObject', 'Microtask']))
  })

  it('reports no PROMISE resource and no I/O resource, where Node reports a promise', async () => {
    const scenario = (): void => {
      void Promise.resolve(1).then(() => { events.push('then') })
      void (async () => { await null; events.push('await') })()
    }
    const nodeList = await recordEvents(node, scenario)
    const shimList = await recordEvents(shim, scenario)
    expect(nodeList.some((line) => line.startsWith('init PROMISE'))).toBe(true)
    expect(shimList.some((line) => line.includes('PROMISE') || line.includes('promise-'))).toBe(false)
    expect(shimList.filter((line) => line.startsWith('init'))).toEqual([])
  })
})

describe('async_hooks.createHook, after the hook is disabled', () => {
  it('reports nothing more, and a second hook enabled later is told from then on', async () => {
    const heard: string[] = []
    const hook = createHook({ init (_id, type) { heard.push(`first ${type}`) } }).enable()
    live.push(hook)
    new AsyncResource('probe-a')
    hook.disable()
    new AsyncResource('probe-b')
    const second = createHook({ init (_id, type) { heard.push(`second ${type}`) } }).enable()
    live.push(second)
    new AsyncResource('probe-c')
    expect(heard).toEqual(['first probe-a', 'second probe-c'])
  })
})
