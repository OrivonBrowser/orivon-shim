// `EventEmitter` of the page's `events` (polyfills/events-emitter.ts), held to Node 24.11.1: every case runs the shim's
// class and `node:events`' beside it and the two answers must be equal, so what an expectation says is what Node
// measured. An error is compared by what an app can read of it: name, code, message, `String(error)`, the first line of
// its stack, its constructor, its own property names and `context`.

import NodeEvents, { EventEmitter as NodeEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import ShimEvents, { EventEmitter as ShimEmitter } from '../events.js'
import { attempt, seen } from './events-support.js'

type Emitter = InstanceType<typeof NodeEmitter>
type EmitterClass = typeof NodeEmitter
const shimClass = ShimEmitter as unknown as EmitterClass
const nodeClass = NodeEmitter
const both: ReadonlyArray<readonly [string, EmitterClass]> = [['shim', shimClass], ['node', nodeClass]]

/** Runs `scenario` against both classes and expects one answer. */
function same (scenario: (EE: EmitterClass) => unknown): void {
  expect(scenario(shimClass)).toEqual(scenario(nodeClass))
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setImmediate(resolve)) }

describe('the shape of the class', () => {
  it('is the module, and EventEmitter.EventEmitter, as in Node', () => {
    expect(ShimEvents).toBe(ShimEmitter)
    expect(ShimEmitter.EventEmitter).toBe(ShimEmitter)
    expect(NodeEvents).toBe(NodeEmitter)
  })

  it('has the prototype members of Node with the same names, lengths and attributes', () => {
    const describeAll = (EE: EmitterClass): unknown => Reflect.ownKeys(EE.prototype).map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(EE.prototype, key) as PropertyDescriptor
      const value = descriptor.value as { name?: string, length?: number } | undefined
      return [String(key), typeof value, value?.name, value?.length, descriptor.enumerable, descriptor.writable, descriptor.configurable]
    })
    same(describeAll)
    expect(describeAll(shimClass)).not.toEqual([])
  })

  it('has the statics it builds with the names, lengths and attributes of Node', () => {
    const statics = (EE: EmitterClass): unknown => ['EventEmitter', 'init', 'listenerCount', 'defaultMaxListeners', 'once'].map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(EE, key) as PropertyDescriptor
      const value = descriptor.value as { name?: string, length?: number } | undefined
      return [key, typeof value, value?.name, value?.length, descriptor.enumerable, descriptor.writable, descriptor.configurable, typeof descriptor.get, typeof descriptor.set]
    })
    same(statics)
  })

  it('is a function that is the same under a call and a `new`, as `EventEmitter.call(this)` needs', () => {
    same((EE) => {
      function Legacy (this: Emitter): void { (EE as unknown as (this: Emitter) => void).call(this) }
      Object.setPrototypeOf(Legacy.prototype, EE.prototype)
      const legacy = new (Legacy as unknown as new () => Emitter)()
      const calls: string[] = []
      legacy.on('x', (value: string) => calls.push(value))
      legacy.emit('x', 'a')
      return [calls, legacy instanceof EE, Reflect.ownKeys(legacy).map(String), EE.length, EE.name]
    })
  })

  it('gives an instance the own properties Node does, in the order Node does, with its two symbols', () => {
    same((EE) => {
      const emitter = new EE()
      return Reflect.ownKeys(emitter).map((key) => [String(key), Object.getOwnPropertyDescriptor(emitter, key)])
    })
  })

  it('shares nothing between instances and keeps `_events` without a prototype', () => {
    same((EE) => {
      const first = new EE()
      const second = new EE()
      first.on('x', () => {})
      return [second.eventNames(), Object.getPrototypeOf((first as unknown as { _events: object })._events), (first as unknown as { _eventsCount: number })._eventsCount]
    })
  })

  it('takes the state of an emitter it is called on whose `_events` it has inherited, as Node does', () => {
    same((EE) => {
      const parent = new EE()
      parent.on('x', () => {})
      const child = Object.create(parent) as Emitter
      ;(EE as unknown as (this: Emitter) => void).call(child)
      const symbols = Object.getOwnPropertySymbols(child).map((symbol) => [String(symbol), (child as unknown as Record<symbol, unknown>)[symbol]])
      return [Object.keys(child), symbols, child.eventNames()]
    })
  })
})

describe('listeners', () => {
  it('are called in order with the arguments, `this` the emitter, and emit answers whether there were any', () => {
    same((EE) => {
      const emitter = new EE()
      const out: unknown[] = []
      emitter.on('x', function (this: unknown, ...args: unknown[]) { out.push(['a', this === emitter, args]) })
      emitter.prependListener('x', () => out.push('first'))
      emitter.once('x', () => out.push('once'))
      emitter.prependOnceListener('x', () => out.push('first once'))
      out.push(emitter.emit('x', 1, 2), emitter.emit('x'), emitter.emit('none'), emitter.emit(Symbol.for('s')))
      return out
    })
  })

  it('may be added and removed while an event is emitted without changing that emit', () => {
    same((EE) => {
      const emitter = new EE()
      const out: string[] = []
      const b = (): void => { out.push('b') }
      emitter.on('x', () => { out.push('a'); emitter.removeListener('x', b); emitter.on('x', () => out.push('late')) })
      emitter.on('x', b)
      emitter.emit('x')
      emitter.emit('x')
      return out
    })
  })

  it('tell newListener and removeListener listeners what they added and removed, wrapped ones by their own function', () => {
    same((EE) => {
      const emitter = new EE()
      const out: unknown[] = []
      emitter.on('newListener', (event, listener) => out.push(['new', String(event), typeof listener, (listener as { name?: string }).name]))
      emitter.on('removeListener', (event, listener) => out.push(['removed', String(event), typeof listener, (listener as { name?: string }).name]))
      const named = function named (): void {}
      emitter.once('x', named)
      emitter.on('y', named)
      emitter.emit('x')
      emitter.off('y', named)
      emitter.removeAllListeners()
      return [out, emitter.eventNames().map(String)]
    })
  })

  it('are listed by eventNames, listeners, rawListeners and listenerCount as Node lists them', () => {
    same((EE) => {
      const emitter = new EE()
      const f = (): void => {}
      const g = (): void => {}
      const symbol = Symbol('s')
      emitter.on('x', f)
      emitter.once('x', f)
      emitter.on('x', g)
      emitter.on(symbol, g)
      emitter.once('y', g)
      const raw = emitter.rawListeners('x')
      return [
        emitter.eventNames().map(String),
        emitter.listeners('x').map((l) => l === f ? 'f' : l === g ? 'g' : '?'),
        raw.map((l) => l === f ? 'f' : l === g ? 'g' : typeof (l as { listener?: unknown }).listener),
        emitter.listeners('none'), emitter.rawListeners('none'),
        emitter.listenerCount('x'), emitter.listenerCount('x', f), emitter.listenerCount('x', g), emitter.listenerCount('x', () => {}),
        emitter.listenerCount('y', g), emitter.listenerCount('y', f), emitter.listenerCount(symbol), emitter.listenerCount('none', f),
        emitter.listenerCount('x', undefined), emitter.listenerCount('x', null as never)
      ]
    })
  })

  it('count the same through the static listenerCount, which ignores a listener, and through objects that are not emitters', () => {
    same((EE) => {
      const emitter = new EE()
      const f = (): void => {}
      emitter.on('x', f)
      emitter.on('x', f)
      const lookalike = { listenerCount: (name: string) => name.length }
      const bare = { _events: { x: f, y: [f, f, f] } }
      return [
        EE.listenerCount(emitter, 'x'), (EE.listenerCount as (...args: unknown[]) => number)(emitter, 'x', f), EE.listenerCount(emitter, 'none'),
        EE.listenerCount(lookalike as never, 'four'), attempt(() => EE.listenerCount(bare as never, 'y')), attempt(() => EE.listenerCount({} as never, 'y')),
        attempt(() => EE.listenerCount(null as never, 'y')), attempt(() => EE.listenerCount(undefined as never, 'y'))
      ]
    })
  })

  it('are removed in the order Node removes them: the last added of equal ones, wrapped ones by the original', () => {
    same((EE) => {
      const emitter = new EE()
      const out: string[] = []
      const f = (): void => { out.push('f') }
      emitter.on('x', f)
      emitter.once('x', f)
      emitter.on('x', f)
      emitter.removeListener('x', f)
      const left = emitter.rawListeners('x').map((l) => typeof (l as { listener?: unknown }).listener)
      emitter.removeListener('x', f)
      emitter.removeListener('x', f)
      emitter.removeListener('x', f)
      return [left, emitter.eventNames(), emitter.listenerCount('x'), (emitter as unknown as { _eventsCount: number })._eventsCount, emitter.removeListener('none', f) === emitter]
    })
  })

  it('are all removed by removeAllListeners with or without a name, announcing each removal when something listens for it', () => {
    same((EE) => {
      const emitter = new EE()
      const out: string[] = []
      for (const name of ['a', 'b']) { emitter.on(name, () => {}); emitter.on(name, () => {}) }
      emitter.on('removeListener', (name) => out.push(String(name)))
      emitter.removeAllListeners('a')
      const afterOne = emitter.eventNames().map(String)
      emitter.removeAllListeners('none')
      emitter.removeAllListeners()
      const quiet = new EE()
      quiet.on('a', () => {})
      quiet.on('b', () => {})
      quiet.removeAllListeners('a')
      const quietNames = quiet.eventNames()
      quiet.removeAllListeners(undefined)
      return [out, afterOne, emitter.eventNames(), quietNames, quiet.eventNames(), Reflect.ownKeys(emitter).map(String)]
    })
  })

  it('refuse what is not a function with ERR_INVALID_ARG_TYPE, naming the listener', () => {
    same((EE) => {
      const emitter = new EE()
      const bad = [undefined, null, 'fn', 5, {}, [], Symbol('s'), 10n, true]
      const methods = ['on', 'addListener', 'once', 'prependListener', 'prependOnceListener', 'removeListener', 'off'] as const
      return methods.flatMap((method) => bad.map((value) => attempt(() => (emitter[method] as (...args: unknown[]) => unknown)('x', value))))
    })
  })

  it('answer a missing listener of removeListener and once with the same error', () => {
    same((EE) => [attempt(() => new EE().removeListener('x', undefined as never)), attempt(() => new EE().once('x', undefined as never))])
  })
})

describe("an 'error' event", () => {
  it('with no listener throws the Error it is given, itself', () => {
    same((EE) => {
      const mistake = new RangeError('boom')
      let thrown: unknown
      try { new EE().emit('error', mistake) } catch (error) { thrown = error }
      return [thrown === mistake, seen(thrown)]
    })
  })

  it('with no listener throws ERR_UNHANDLED_ERROR for anything else, with the value as context (written as util.inspect writes the shapes it renders as Node does)', () => {
    same((EE) => [
      attempt(() => new EE().emit('error', 'text')),
      attempt(() => new EE().emit('error', { a: 1, b: [1, 2] })),
      attempt(() => new EE().emit('error')),
      attempt(() => new EE().emit('error', undefined)),
      attempt(() => new EE().emit('error', null)),
      attempt(() => new EE().emit('error', 5)),
      attempt(() => new EE().emit('error', true)),
      attempt(() => new EE().emit('error', ['a', 1])),
      attempt(() => new EE().emit('error', { message: 'looks like one' })),
      attempt(() => new EE().emit('error', { nested: { deeper: { deepest: { gone: 1 } } } }))
    ])
  })

  it('carries a Symbol or a BigInt as context, whatever the message says of it', () => {
    for (const value of [Symbol('s'), 10n, -0]) {
      const read = (EE: EmitterClass): unknown => {
        const { threw } = attempt(() => new EE().emit('error', value)) as { threw: { code: string, context: unknown, ctor: string, own: string[] } }
        return [threw.code, Object.is(threw.context, value), threw.ctor, threw.own]
      }
      expect(read(shimClass)).toEqual(read(nodeClass))
    }
  })

  it('is heard by its listeners without a throw, and the throwing emitter is left as it was', () => {
    same((EE) => {
      const emitter = new EE()
      const heard: unknown[] = []
      const failing = new EE()
      const thrown = attempt(() => failing.emit('error', 'x'))
      emitter.on('error', (error) => heard.push(error))
      return [thrown, emitter.emit('error', 'y'), heard, failing.eventNames()]
    })
  })

  it('is heard first by the listeners of errorMonitor, which do not stop the throw', () => {
    same((EE) => {
      const monitor = EE.errorMonitor
      const out: unknown[] = []
      const emitter = new EE()
      emitter.on(monitor, (error) => out.push(['monitor', error]))
      const failing = attempt(() => emitter.emit('error', 'unheard'))
      emitter.on('error', (error) => out.push(['listener', error]))
      emitter.emit('error', 'heard')
      emitter.emit(monitor, 'direct')
      return [out, failing]
    })
  })

  it('keeps hearing the symbol it was made with when the errorMonitor static is reassigned', () => {
    same((EE) => {
      const original = EE.errorMonitor
      const other = Symbol('other')
      const out: unknown[] = []
      try {
        ;(EE as unknown as { errorMonitor: symbol }).errorMonitor = other
        const emitter = new EE()
        emitter.on(original, (error) => out.push(['original', error]))
        emitter.on(other, (error) => out.push(['other', error]))
        emitter.on('error', () => {})
        emitter.emit('error', 'x')
      } finally {
        ;(EE as unknown as { errorMonitor: symbol }).errorMonitor = original
      }
      return out
    })
  })

  it('carries a hook that makes the stack tell where it was emitted, as Node leaves it for its inspector', () => {
    const hook = (EE: EmitterClass): unknown => {
      class Named extends EE {}
      const failing = new Named()
      let thrown: Error | undefined
      try { failing.emit('error', new Error('boom')) } catch (error) { thrown = error as Error }
      const symbol = Object.getOwnPropertySymbols(thrown)[0] as symbol
      const descriptor = Object.getOwnPropertyDescriptor(thrown, symbol) as PropertyDescriptor
      const text = (descriptor.value as () => string)()
      return [String(symbol), descriptor.enumerable, descriptor.writable, descriptor.configurable, text.split('\n').filter((line) => !/^\s+at /.test(line)), text.includes("Emitted 'error' event on Named instance at:")]
    }
    expect(hook(shimClass)).toEqual(hook(nodeClass))
  })
})

describe('max listeners', () => {
  it('start at 10 and are set and read as Node sets and reads them, refusing what is no count', () => {
    same((EE) => {
      const emitter = new EE()
      const out: unknown[] = [EE.defaultMaxListeners, emitter.getMaxListeners()]
      out.push(emitter.setMaxListeners(3) === emitter, emitter.getMaxListeners(), (emitter as unknown as { _maxListeners: unknown })._maxListeners)
      for (const value of [-1, NaN, '1', undefined, null, {}, 1.5, Infinity, 0]) out.push(attempt(() => emitter.setMaxListeners(value as number) === emitter), emitter.getMaxListeners())
      return out
    })
  })

  it('have a default that is a validated accessor shared by every emitter', () => {
    same((EE) => {
      const before = EE.defaultMaxListeners
      const emitter = new EE()
      const out: unknown[] = []
      try {
        EE.defaultMaxListeners = 7
        out.push(emitter.getMaxListeners(), new EE().getMaxListeners())
        for (const value of [-1, NaN, '5', undefined, null, 0, Infinity]) out.push(attempt(() => { EE.defaultMaxListeners = value as number }), EE.defaultMaxListeners)
      } finally { EE.defaultMaxListeners = before }
      return out
    })
  })

  it('make a listener beyond them a MaxListenersExceededWarning, once per event name, naming the emitter', async () => {
    const warningsOf = async (EE: EmitterClass): Promise<unknown[]> => {
      const warnings: Array<Error & { emitter?: unknown, type?: unknown, count?: unknown }> = []
      const collect = (warning: Error): void => { warnings.push(warning) }
      process.on('warning', collect)
      try {
        class Named extends EE {}
        const plain = new EE()
        for (let i = 0; i < 11; i++) plain.on('foo', () => {})
        plain.on('foo', () => {})
        const named = new Named()
        named.setMaxListeners(1)
        const symbol = Symbol('sym')
        named.on(symbol, () => {})
        named.once(symbol, () => {})
        named.prependListener(symbol, () => {})
        const zero = new EE()
        zero.setMaxListeners(0)
        for (let i = 0; i < 20; i++) zero.on('z', () => {})
        await settle()
        return warnings.map((warning) => [warning.name, warning.message, warning.type === 'foo' || String(warning.type), warning.count, warning.constructor.name, Object.getOwnPropertyNames(warning).sort(), warning.emitter === plain ? 'plain' : warning.emitter === named ? 'named' : '?'])
      } finally { process.off('warning', collect) }
    }
    const fromShim = await warningsOf(shimClass)
    expect(fromShim).toEqual(await warningsOf(nodeClass))
    expect(fromShim).toHaveLength(2)
  })
})

describe('captureRejections', () => {
  /** Runs `scenario` on a class in a fresh tick and answers what happened, in order. */
  async function trace (EE: EmitterClass, scenario: (EE: EmitterClass, out: unknown[]) => void): Promise<unknown[]> {
    const out: unknown[] = []
    const onRejection = (reason: unknown): void => { out.push(['unhandled rejection', seen(reason)]) }
    const listeners = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', onRejection)
    try {
      scenario(EE, out)
      await settle()
      await settle()
    } finally {
      process.off('unhandledRejection', onRejection)
      for (const listener of listeners) process.on('unhandledRejection', listener)
    }
    return out
  }

  async function bothTraces (scenario: (EE: EmitterClass, out: unknown[]) => void): Promise<void> {
    const fromShim = await trace(shimClass, scenario)
    expect(fromShim).toEqual(await trace(nodeClass, scenario))
  }

  it('routes the rejection of a listener to the error event when the option is on', async () => {
    await bothTraces((EE, out) => {
      const emitter = new EE({ captureRejections: true })
      emitter.on('error', (error) => out.push(['error', (error as Error).message]))
      emitter.on('x', async () => { throw new Error('rejected') })
      emitter.on('x', async () => { out.push('second listener') })
      out.push(emitter.emit('x'))
      out.push('after emit')
    })
  })

  it('leaves the rejection unhandled when the option is off, or any other value that is falsy', async () => {
    await bothTraces((EE, out) => {
      for (const options of [undefined, {}, { captureRejections: false }, { captureRejections: 0 }, { captureRejections: undefined }, { captureRejections: null }]) {
        const emitter = new EE(options as never)
        emitter.on('error', (error) => out.push(['error', (error as Error).message]))
        emitter.on('x', async () => { throw new Error(`rejected ${JSON.stringify(options)}`) })
        emitter.emit('x')
      }
    })
  })

  it('refuses an option that is truthy and not a boolean', () => {
    same((EE) => [attempt(() => new EE({ captureRejections: 'yes' as never })), attempt(() => new EE({ captureRejections: 1 as never })), attempt(() => new EE({ captureRejections: {} as never }))])
  })

  it('calls the nodejs.rejection method of the emitter, if it has one, with the error, the event and the arguments', async () => {
    await bothTraces((EE, out) => {
      class Custom extends EE {
        [Symbol.for('nodejs.rejection')] (error: Error, event: string, ...args: unknown[]): void { out.push(['rejection', error.message, event, args, this === emitter]) }
      }
      const emitter = new Custom({ captureRejections: true })
      emitter.on('error', () => out.push('error event'))
      emitter.on('x', async () => { throw new Error('rejected') })
      emitter.emit('x', 1, 'two')
    })
  })

  it('hears the error event with the capture switched off while it is delivered, and on again after', async () => {
    await bothTraces((EE, out) => {
      const emitter = new EE({ captureRejections: true })
      const flag = (): unknown => Object.getOwnPropertySymbols(emitter).map((symbol) => [String(symbol), (emitter as unknown as Record<symbol, unknown>)[symbol]])
      emitter.on('error', () => { out.push(['inside error listener', flag()]); throw new Error('the handler threw') })
      emitter.on('x', async () => { throw new Error('rejected') })
      process.once('uncaughtException', (error) => out.push(['uncaught', error.message, flag()]))
      emitter.emit('x')
    })
  })

  it('has no error event to deliver to: the rejection throws in the next tick as ERR_UNHANDLED_ERROR or the error itself', async () => {
    await bothTraces((EE, out) => {
      const emitter = new EE({ captureRejections: true })
      emitter.on('x', async () => { throw new Error('rejected') })
      emitter.on('y', async () => { throw 'a string' }) // eslint-disable-line @typescript-eslint/only-throw-error
      process.on('uncaughtException', function listener (error) { out.push(['uncaught', seen(error)]); if (out.length > 1) process.off('uncaughtException', listener) })
      emitter.emit('x')
      emitter.emit('y')
    })
  })

  it('takes the then of a thenable that throws as an error emitted at once, and ignores a result without a then', async () => {
    await bothTraces((EE, out) => {
      const emitter = new EE({ captureRejections: true })
      emitter.on('error', (error) => out.push(['error', (error as Error).message]))
      emitter.on('x', () => ({ get then (): never { throw new Error('then threw') } }))
      emitter.on('x', () => ({ then: undefined }))
      emitter.on('x', () => 5)
      emitter.on('x', () => ({ then (_: unknown, reject: (reason: unknown) => void) { reject(new Error('thenable rejected')) } }))
      emitter.emit('x')
      out.push('sync part done')
    })
  })

  it('does nothing about a promise that is fulfilled, or from an emitter without the option', async () => {
    await bothTraces((EE, out) => {
      const capturing = new EE({ captureRejections: true })
      capturing.on('error', (error) => out.push(['error', error]))
      capturing.on('x', async () => 'fine')
      capturing.emit('x')
      const plain = new EE()
      plain.on('x', async () => { throw new Error('plain rejected') })
      plain.on('error', (error) => out.push(['plain error', error]))
      plain.emit('x')
    })
  })

  it('takes its default from EventEmitter.captureRejections when that is set on the function', async () => {
    const fromDefault = async (EE: EmitterClass): Promise<unknown[]> => {
      const holder = EE as unknown as { captureRejections: boolean }
      const previous = holder.captureRejections
      holder.captureRejections = true
      try {
        return await trace(EE, (_, out) => {
          const emitter = new EE()
          emitter.on('error', (error) => out.push(['error', (error as Error).message]))
          emitter.on('x', async () => { throw new Error('rejected by default') })
          emitter.emit('x')
          const off = new EE({ captureRejections: false })
          off.on('error', (error) => out.push(['off error', (error as Error).message]))
          off.on('x', async () => { throw new Error('rejected with the option off') })
          off.emit('x')
        })
      } finally {
        holder.captureRejections = previous
      }
    }
    const fromShim = await fromDefault(shimClass)
    expect(fromShim).toEqual(await fromDefault(nodeClass))
    expect(fromShim[0]).toEqual(['error', 'rejected by default'])
  })
})

describe('the module as the bundles read it', () => {
  it('has the named exports of the names this file builds, as the function and the statics of the class', async () => {
    const namespace = await import('../events.js') as unknown as Record<string, unknown>
    expect(namespace.default).toBe(ShimEmitter)
    expect(namespace.EventEmitter).toBe(ShimEmitter)
    for (const name of ['once', 'init', 'listenerCount']) expect(namespace[name]).toBe((ShimEmitter as unknown as Record<string, unknown>)[name])
    expect(namespace.defaultMaxListeners).toBe(10)
    const nodeNamespace = await import('node:events') as unknown as Record<string, unknown>
    for (const name of ['default', 'EventEmitter', 'once', 'init', 'listenerCount', 'defaultMaxListeners']) expect(Object.keys(namespace)).toContain(name)
    for (const name of ['default', 'EventEmitter', 'once', 'init', 'listenerCount', 'defaultMaxListeners']) expect(Object.keys(nodeNamespace)).toContain(name)
  })
})
