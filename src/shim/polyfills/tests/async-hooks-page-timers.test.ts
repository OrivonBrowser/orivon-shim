// The wrappers over the timer functions `globals.ts` installs in a page, not Node's own: its `Timeout` and `Immediate`
// classes, an immediate carried by a MessageChannel, and a `process.nextTick` that queues a microtask through the global
// `queueMicrotask`. A tick is one resource there, as in Node, and a store survives each of them.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installGlobals } from '../../globals.js'
import { NODE_IDENTITY } from '../../node-identity.js'
import { AsyncLocalStorage, createHook } from '../async-hooks.js'

const NAMES = ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'process'] as const
type Saved = Record<(typeof NAMES)[number], unknown>

let saved: Saved
let page: Record<string, unknown> & { process: { nextTick: (callback: (...args: unknown[]) => void, ...args: unknown[]) => void } }
const live: Array<{ disable: () => unknown }> = []

beforeEach(async () => {
  // Vitest puts back a tick after each call to its runner the `process.nextTick` it found: let that pass first.
  await new Promise<void>((resolve) => setImmediate(resolve))
  const target: Record<string, unknown> = {}
  installGlobals({ node: NODE_IDENTITY, root: '/app', tmpdir: '/tmp' }, target as never)
  page = target as typeof page
  const g = globalThis as unknown as Saved
  saved = Object.fromEntries(NAMES.map((name) => [name, g[name]])) as Saved
  for (const name of NAMES) (g as Record<string, unknown>)[name] = page[name]
})

afterEach(() => {
  for (const hook of live.splice(0)) hook.disable()
  for (const name of NAMES) (globalThis as unknown as Record<string, unknown>)[name] = saved[name]
})

const sleep = async (ms: number): Promise<void> => { await new Promise<void>((resolve) => { globalThis.setTimeout(resolve, ms) }) }

describe('async_hooks over the timer functions of a page', () => {
  it('reports one resource for each timer, immediate, tick and microtask, and each ends once', async () => {
    const types: string[] = []
    const ids = new Map<number, string>()
    const destroyed: string[] = []
    const hook = createHook({
      init (id, type) { ids.set(id, type); types.push(type) },
      destroy (id) { destroyed.push(ids.get(id) ?? '?') }
    }).enable()
    live.push(hook)
    const ran: string[] = []
    globalThis.setTimeout(() => { ran.push('timeout') }, 1)
    const interval = globalThis.setInterval(() => { ran.push('interval'); globalThis.clearInterval(interval) }, 1)
    globalThis.setImmediate(() => { ran.push('immediate') })
    page.process.nextTick(() => { ran.push('tick') })
    queueMicrotask(() => { ran.push('microtask') })
    await sleep(20)
    expect(ran.sort()).toEqual(['immediate', 'interval', 'microtask', 'tick', 'timeout'])
    expect(new Set(types)).toEqual(new Set(['Immediate', 'Microtask', 'TickObject', 'Timeout']))
    // The tick queues its microtask through the global: that is the same tick, not a second `Microtask`.
    expect(types.filter((type) => type === 'TickObject')).toHaveLength(1)
    expect(types.filter((type) => type === 'Microtask')).toHaveLength(1)
    expect(destroyed.filter((type) => type === 'TickObject')).toHaveLength(1)
    expect(destroyed.filter((type) => type === 'Immediate')).toHaveLength(1)
    hook.disable()
  })

  it('carries a store into each, across `refresh` and a clear', async () => {
    const storage = new AsyncLocalStorage<string>()
    const seen: string[] = []
    const note = (label: string): void => { seen.push(`${label}=${String(storage.getStore())}`) }
    storage.run('S', () => {
      globalThis.setTimeout(() => { note('timeout') }, 1)
      globalThis.setImmediate(() => { note('immediate') })
      page.process.nextTick(() => { note('tick') })
      queueMicrotask(() => { note('microtask') })
      const refreshed = globalThis.setTimeout(() => { note('refreshed') }, 1) as unknown as { refresh: () => void }
      refreshed.refresh()
      globalThis.clearTimeout(globalThis.setTimeout(() => { note('never') }, 1))
    })
    await sleep(20)
    storage.disable()
    expect(seen.sort()).toEqual(['immediate=S', 'microtask=S', 'refreshed=S', 'tick=S', 'timeout=S'])
  })
})
