// `events`' listener limits and `EventEmitterAsyncResource`, each case run on the shim and on Node 24.11.1.

import * as nodeAsyncHooks from 'node:async_hooks'
import * as nodeEvents from 'node:events'
import { describe, expect, it } from 'vitest'
import * as shimAsyncHooks from '../async-hooks.js'
import * as shimEvents from '../events.js'

type Events = typeof nodeEvents
type Hooks = typeof nodeAsyncHooks

const SIDES: Array<[string, Events, Hooks]> = [
  ['node', nodeEvents, nodeAsyncHooks],
  ['shim', shimEvents as unknown as Events, shimAsyncHooks as unknown as Hooks]
]

const caught = (run: () => unknown): unknown => {
  try { return ['returns', run()] } catch (error) { const { name, code, message } = error as NodeJS.ErrnoException; return [name, code, message] }
}

describe('setMaxListeners and getMaxListeners', () => {
  function limits (events: Events): unknown[] {
    const { getMaxListeners, setMaxListeners, EventEmitter } = events as typeof events & { getMaxListeners: (of: never) => number, setMaxListeners: (n?: number, ...targets: unknown[]) => void }
    const target = new EventTarget()
    const signal = new AbortController().signal
    const emitter = new EventEmitter()
    const read = (): unknown[] => [target, signal, emitter].map((each) => String(getMaxListeners(each as never)))
    const seen: unknown[] = [read()]
    setMaxListeners(3, target, signal, emitter as never)
    seen.push(read(), emitter.getMaxListeners())
    setMaxListeners(Infinity, target)
    seen.push(read())
    const kept = EventEmitter.defaultMaxListeners
    try {
      setMaxListeners(25)
      seen.push(EventEmitter.defaultMaxListeners, getMaxListeners(new EventTarget() as never), getMaxListeners(new AbortController().signal as never), getMaxListeners(new EventEmitter() as never))
      setMaxListeners()
      seen.push(EventEmitter.defaultMaxListeners)
    } finally { EventEmitter.defaultMaxListeners = kept }
    for (const given of [undefined, null, {}, 1, 'x']) seen.push(caught(() => getMaxListeners(given as never)))
    for (const given of [[-1], ['1'], [NaN], [1, {}], [undefined, target]]) seen.push(caught(() => (setMaxListeners as (...args: unknown[]) => unknown)(...given)))
    return seen
  }

  it('keeps the number on an emitter, an EventTarget and an AbortSignal, and refuses what Node refuses', () => {
    expect(limits(shimEvents as unknown as Events)).toEqual(limits(nodeEvents))
  })
})

describe('EventEmitterAsyncResource', () => {
  async function run (events: Events, hooks: Hooks): Promise<unknown[]> {
    const log: unknown[] = []
    const ids = new Set<number>()
    const hook = hooks.createHook({
      init (id, type, trigger, resource) { if (type === 'Named') { ids.add(id); log.push(['init', type, typeof trigger, (resource as object).constructor.name]) } },
      before (id) { if (ids.has(id)) log.push('before') },
      after (id) { if (ids.has(id)) log.push('after') },
      destroy (id) { if (ids.has(id)) log.push('destroy') }
    }).enable()
    try {
      class Named extends events.EventEmitterAsyncResource {}
      const made = new Named()
      made.on('x', () => log.push(['inside', hooks.executionAsyncId() === made.asyncId, hooks.executionAsyncResource() === made.asyncResource, hooks.triggerAsyncId() === made.triggerAsyncId]))
      log.push(made.emit('x'), made.emit('none'))
      made.emitDestroy()
      const storage = new hooks.AsyncLocalStorage<string>()
      const carried = storage.run('made here', () => new events.EventEmitterAsyncResource({ name: 'other' }))
      carried.on('x', () => log.push(storage.getStore()))
      storage.run('emitted here', () => carried.emit('x'))
      log.push((made.asyncResource as unknown as { eventEmitter: unknown }).eventEmitter === made, Object.keys(made))
      await new Promise((resolve) => setTimeout(resolve, 20))
    } finally { hook.disable() }
    const Class = events.EventEmitterAsyncResource as unknown as { new (options?: unknown): { asyncId: number }, prototype: Record<string, (...args: unknown[]) => unknown> }
    log.push(Class.name, Class.length, Object.getOwnPropertyNames(Class.prototype))
    for (const options of [undefined, {}, { name: 1 }]) log.push(caught(() => new Class(options)))
    log.push(typeof new Class('by string').asyncId)
    for (const key of ['asyncId', 'triggerAsyncId', 'asyncResource']) log.push(caught(() => Object.getOwnPropertyDescriptor(Class.prototype, key)?.get?.call({})))
    for (const key of ['emit', 'emitDestroy']) log.push(caught(() => Class.prototype[key]!.call({}, 'x')))
    return log
  }

  it('is told to an async hook, runs its listeners in the scope it was made in and refuses as Node does', async () => {
    const [node, shim] = [await run(SIDES[0]![1], SIDES[0]![2]), await run(SIDES[1]![1], SIDES[1]![2])]
    expect(node).toContain('destroy')
    expect(node).toContain('made here')
    expect(shim).toEqual(node)
  })
})
