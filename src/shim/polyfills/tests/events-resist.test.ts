// The shim's `abort` listeners beside Node 24.11.1's when an earlier listener of the same event calls
// `stopImmediatePropagation()`: Node registers its own so that they run, and so does the shim (events-resist.ts).

import NodeEvents from 'node:events'
import * as nodeTimers from 'node:timers/promises'
import * as nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import ShimEvents from '../events.js'
import { setImmediate, setInterval, setTimeout } from '../timers-promises.js'
import { aborted } from '../util-abort.js'

interface Api {
  addAbortListener: typeof NodeEvents.addAbortListener
  once: typeof NodeEvents.once
  on: typeof NodeEvents.on
  aborted: typeof nodeUtil.aborted
  setTimeout: typeof nodeTimers.setTimeout
  setImmediate: typeof nodeTimers.setImmediate
  setInterval: typeof nodeTimers.setInterval
}

const { addAbortListener, once, on } = ShimEvents as unknown as typeof NodeEvents
const shim = { addAbortListener, once, on, aborted, setTimeout, setImmediate, setInterval } as unknown as Api
const node: Api = { ...nodeTimers, addAbortListener: NodeEvents.addAbortListener, once: NodeEvents.once, on: NodeEvents.on, aborted: nodeUtil.aborted }

function stopped (): AbortController {
  const controller = new AbortController()
  controller.signal.addEventListener('abort', (event) => { event.stopImmediatePropagation() })
  return controller
}

async function settles (promise: Promise<unknown>): Promise<string> {
  return await Promise.race([
    promise.then(() => 'resolved', (error: unknown) => (error as Error).name),
    new Promise<string>((resolve) => { globalThis.setTimeout(() => { resolve('pending') }, 50) })
  ])
}

const cases: Array<[string, (api: Api, controller: AbortController) => Promise<unknown>]> = [
  ['once on an emitter', (api, { signal }) => api.once(new NodeEvents(), 'x', { signal })],
  ['once on an EventTarget', (api, { signal }) => api.once(new EventTarget(), 'x', { signal })],
  ['on', async (api, { signal }) => await api.on(new NodeEvents(), 'x', { signal }).next()],
  ['util.aborted', (api, { signal }) => api.aborted(signal, {})],
  ['timers setTimeout', (api, { signal }) => api.setTimeout(10_000, undefined, { signal })],
  ['timers setImmediate', (api, { signal }) => api.setImmediate(undefined, { signal })],
  ['timers setInterval', async (api, { signal }) => await api.setInterval(10_000, undefined, { signal })[Symbol.asyncIterator]().next()]
]

describe('a listener that stops the abort event', () => {
  it.each(cases)('does not stop %s', async (_name, run) => {
    const outcomes: string[] = []
    for (const api of [node, shim]) {
      const controller = stopped()
      const promise = run(api, controller)
      controller.abort()
      outcomes.push(await settles(promise))
    }
    expect(outcomes[1]).toBe(outcomes[0])
    expect(outcomes[1]).not.toBe('pending')
  })

  it('does not stop addAbortListener, which runs once, and not at all after its disposal', () => {
    for (const api of [node, shim]) {
      const controller = stopped()
      let ran = 0
      let disposed = 0
      api.addAbortListener(controller.signal, () => { ran++ })
      api.addAbortListener(controller.signal, () => { disposed++ })[Symbol.dispose]()
      controller.abort()
      expect([ran, disposed]).toEqual([1, 0])
    }
  })

  it('leaves the method\'s name and length, and runs nothing twice when the listener runs first', () => {
    const controller = new AbortController()
    let ran = 0
    addAbortListener(controller.signal, () => { ran++ })
    controller.signal.addEventListener('abort', (event) => { event.stopImmediatePropagation() })
    controller.abort()
    expect(ran).toBe(1)
    const { name, length } = Event.prototype.stopImmediatePropagation
    expect([name, length]).toEqual(['stopImmediatePropagation', 0])
  })
})
