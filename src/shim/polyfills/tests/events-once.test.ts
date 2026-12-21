// `events.once` of the page's `events` (polyfills/events-once.ts), held to Node 24.11.1: every case runs the shim's
// function and `node:events`' beside it, on the emitter classes each brings, and the two fates and the listeners left
// behind must be equal.

import { once as nodeOnce, EventEmitter as NodeEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { once as shimOnce, EventEmitter as ShimEmitter } from '../events.js'
import { seen } from './events-support.js'

type Once = typeof nodeOnce
type EmitterClass = typeof NodeEmitter
const shimSide: readonly [Once, EmitterClass] = [shimOnce as unknown as Once, ShimEmitter as unknown as EmitterClass]
const nodeSide: readonly [Once, EmitterClass] = [nodeOnce, NodeEmitter]

/** What a promise came to: its value, or what an app can read of its error. */
async function fate (promise: Promise<unknown>): Promise<unknown> {
  try { return { resolved: await promise } } catch (error) { return { rejected: seen(error) } }
}

/** Runs `scenario` against the shim's side and Node's, and expects one answer. */
async function same (scenario: (once: Once, EE: EmitterClass) => Promise<unknown>): Promise<void> {
  const fromShim = await scenario(...shimSide)
  expect(fromShim).toEqual(await scenario(...nodeSide))
}

const counts = (emitter: InstanceType<EmitterClass>, ...names: string[]): number[] => names.map((name) => emitter.listenerCount(name))

describe('once', () => {
  it('is an async function named once that takes two parameters', () => {
    const read = (once: Once): unknown => [once.name, once.length, Object.prototype.toString.call(once), Object.getOwnPropertyNames(once).sort()]
    expect(read(shimOnce as unknown as Once)).toEqual(read(nodeOnce))
  })

  it('resolves with the array of the arguments of the next emit, and leaves no listener of its own', async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const pending = once(emitter, 'x')
      const during = counts(emitter, 'x', 'error')
      emitter.emit('x', 1, 'two', { three: 3 })
      return [during, await fate(pending), counts(emitter, 'x', 'error'), emitter.eventNames()]
    })
  })

  it('hears one emit only, even of a name emitted twice at once', async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const pending = once(emitter, 'x')
      emitter.emit('x', 'first')
      emitter.emit('x', 'second')
      return [await fate(pending), counts(emitter, 'x')]
    })
  })

  it('waits for a Symbol name too, and for a name emitted with no argument', async () => {
    await same(async (once, EE) => {
      const symbol = Symbol('s')
      const emitter = new EE()
      const named = once(emitter, symbol)
      const bare = once(emitter, 'bare')
      emitter.emit(symbol, 1)
      emitter.emit('bare')
      return [await fate(named), await fate(bare)]
    })
  })

  it("rejects with the first argument of an 'error' event, and takes both its listeners away", async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const pending = once(emitter, 'x')
      emitter.emit('error', new RangeError('bad'))
      return [await fate(pending), counts(emitter, 'x', 'error')]
    })
  })

  it("rejects with the value of an 'error' event that is not an Error, and holds the error event itself", async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const pending = once(emitter, 'x')
      const heard = emitter.emit('error', 'not an error')
      return [heard, await fate(pending)]
    })
  })

  it("resolves with the arguments when the name is 'error', as the event itself", async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const pending = once(emitter, 'error')
      emitter.emit('error', 'plain', 2)
      return [await fate(pending), counts(emitter, 'error')]
    })
  })

  it('leaves the other listeners of the event in place and in order', async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const order: string[] = []
      emitter.on('x', () => order.push('before'))
      const pending = once(emitter, 'x')
      emitter.on('x', () => order.push('after'))
      emitter.emit('x')
      await pending
      emitter.emit('x')
      return order
    })
  })

  it('settles in the same ticks as Node: after the microtasks a listener queues first', async () => {
    await same(async (once, EE) => {
      const order: string[] = []
      const emitter = new EE()
      const pending = once(emitter, 'x').then(() => order.push('once'))
      emitter.emit('x')
      queueMicrotask(() => order.push('microtask'))
      void Promise.resolve().then(() => order.push('resolved'))
      await pending
      return order
    })
  })
})

describe('once with a signal', () => {
  it('rejects at once with an AbortError whose cause is the signal reason, when the signal was aborted already', async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      return [await fate(once(emitter, 'x', { signal: AbortSignal.abort() })), await fate(once(emitter, 'x', { signal: AbortSignal.abort('why') })), emitter.eventNames()]
    })
  })

  it('rejects when the signal aborts later, with the reason as the cause, and takes its listeners away', async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const controller = new AbortController()
      const pending = once(emitter, 'x', { signal: controller.signal })
      const during = counts(emitter, 'x', 'error')
      controller.abort(new Error('custom reason'))
      return [during, await fate(pending), counts(emitter, 'x', 'error'), emitter.eventNames()]
    })
  })

  it('stops listening to the signal once the event came, so a later abort does nothing', async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const controller = new AbortController()
      const pending = once(emitter, 'x', { signal: controller.signal })
      emitter.emit('x', 'in time')
      const settled = await fate(pending)
      controller.abort()
      return [settled, counts(emitter, 'x', 'error')]
    })
  })

  it('stops listening to the signal once an error rejected it', async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const controller = new AbortController()
      const pending = once(emitter, 'x', { signal: controller.signal })
      emitter.emit('error', new Error('first'))
      const settled = await fate(pending)
      controller.abort()
      emitter.emit('x')
      return [settled, counts(emitter, 'x', 'error')]
    })
  })

  it('takes an options object with a signal of undefined, and an options object that is frozen', async () => {
    await same(async (once, EE) => {
      const emitter = new EE()
      const pending = once(emitter, 'x', Object.freeze({ signal: undefined }))
      emitter.emit('x', 1)
      return fate(pending)
    })
  })
})

describe('once with arguments Node refuses', () => {
  it('rejects, never throws, for options that are no object', async () => {
    await same(async (once, EE) => {
      const out: unknown[] = []
      for (const options of [null, 'a', 5, true, [], () => {}, Symbol('s')]) out.push(await fate(once(new EE(), 'x', options as never)))
      return out
    })
  })

  it('rejects for a signal that is no AbortSignal', async () => {
    await same(async (once, EE) => {
      const out: unknown[] = []
      for (const signal of [{}, 'a', null, 5, true, []]) out.push(await fate(once(new EE(), 'x', { signal } as never)))
      return out
    })
  })

  it('rejects for an emitter with neither interface, and for none at all', async () => {
    await same(async (once) => {
      const out: unknown[] = []
      for (const emitter of [{}, [], 'a', 5, () => {}, { on: 1 }, { addEventListener: 1 }]) out.push(await fate(once(emitter as never, 'x')))
      return out
    })
  })

  it('rejects with the TypeError the engine writes for an emitter that is null or undefined', async () => {
    await same(async (once) => [await fate(once(null as never, 'x')), await fate(once(undefined as never, 'x'))])
  })

  it('returns a promise for each of them, so a call is awaited for its refusal', async () => {
    await same(async (once, EE) => {
      const promise = once(new EE(), 'x', null as never)
      const isPromise = promise instanceof Promise
      await fate(promise)
      return isPromise
    })
  })
})

describe('once on an EventTarget', () => {
  it('resolves with the array holding the event, and removes its listener', async () => {
    await same(async (once) => {
      const target = new EventTarget()
      const pending = once(target as never, 'x')
      const event = new Event('x')
      target.dispatchEvent(event)
      const [first, ...rest] = await pending as unknown[]
      return [first === event, rest.length]
    })
  })

  it("treats an 'error' event of a target as an event like any other", async () => {
    await same(async (once) => {
      const target = new EventTarget()
      const pending = once(target as never, 'x')
      const failure = new Event('error')
      target.dispatchEvent(failure)
      const raced = await Promise.race([pending.then(() => 'settled', () => 'rejected'), new Promise((resolve) => setTimeout(() => resolve('pending'), 20))])
      target.dispatchEvent(new Event('x'))
      return [raced, (await pending as unknown[]).length]
    })
  })

  it('rejects with an AbortError when the signal aborts, and with none left over', async () => {
    await same(async (once) => {
      const target = new EventTarget()
      const controller = new AbortController()
      const pending = once(target as never, 'x', { signal: controller.signal })
      controller.abort()
      const rejected = await fate(pending)
      target.dispatchEvent(new Event('x'))
      return [rejected]
    })
  })

  it('rejects at once when the signal was aborted already', async () => {
    await same(async (once) => fate(once(new EventTarget() as never, 'x', { signal: AbortSignal.abort() })))
  })

  it('listens to an AbortSignal that is itself the target', async () => {
    await same(async (once) => {
      const controller = new AbortController()
      const pending = once(controller.signal as never, 'abort')
      controller.abort()
      const [event] = await pending as unknown[]
      return (event as Event).type
    })
  })
})
