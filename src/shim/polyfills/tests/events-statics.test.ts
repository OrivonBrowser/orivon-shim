// The statics of the page's `events` beside `EventEmitter` and `once`: `on`, `addAbortListener`, `getEventListeners`,
// `getMaxListeners`, `setMaxListeners`, `errorMonitor`, `captureRejections`, `captureRejectionSymbol`, `usingDomains`
// and `EventEmitterAsyncResource`. Every case runs the shim's module and `node:events` beside each other and the two
// answers must be equal, so what an expectation says is what Node 24.11.1 measured. The cases where a page cannot be
// equal (a platform EventTarget's listeners and its leak warning) are written out as their own expectations.

import NodeEvents from 'node:events'
import { AsyncLocalStorage as NodeLocalStorage, executionAsyncId as nodeExecutionAsyncId } from 'node:async_hooks'
import { describe, expect, it } from 'vitest'
import { AsyncLocalStorage as ShimLocalStorage, executionAsyncId as shimExecutionAsyncId } from '../async-hooks.js'
import ShimEvents from '../events.js'

/** `typeof NodeEvents`, and the three statics Node has that its typings leave out. */
type Module = typeof NodeEvents & { kMaxEventTargetListeners: symbol, kMaxEventTargetListenersWarned: symbol, usingDomains: boolean }
const shimModule = ShimEvents as unknown as Module
const nodeModule = NodeEvents as Module
const both: ReadonlyArray<readonly [string, Module]> = [['shim', shimModule], ['node', nodeModule]]

/** Run alone, Node writes `TypeError [ERR_X]: ...` as the first line of a stack; vitest's own stack formatting drops the code, so both are compared without it (events-statics.test.ts holds the shim's to Node's own form). */
const CODE_IN_HEAD = /^(\w+) \[[A-Z_]+\]:/

/** What an app can read of a thrown value. */
function seen (value: unknown): unknown {
  if (!(value instanceof Error)) return { notAnError: value }
  const error = value as Error & { code?: string, cause?: unknown }
  return {
    name: error.name,
    code: error.code,
    message: error.message,
    string: String(error),
    head: String(error.stack).split('\n')[0]?.replace(CODE_IN_HEAD, '$1:'),
    ctor: error.constructor.name,
    isTypeError: error instanceof TypeError,
    isRangeError: error instanceof RangeError,
    own: Object.getOwnPropertyNames(error).sort(),
    cause: error.cause
  }
}

function attempt (run: () => unknown): unknown {
  try { return { returned: run() } } catch (error) { return { threw: seen(error) } }
}

async function attemptAsync (run: () => unknown): Promise<unknown> {
  try { return { returned: await run() } } catch (error) { return { threw: seen(error) } }
}

/** Runs `scenario` against both modules and expects one answer. */
function same (scenario: (events: Module) => unknown): void {
  expect(scenario(shimModule)).toEqual(scenario(nodeModule))
}

async function sameAsync (scenario: (events: Module) => unknown): Promise<void> {
  expect(await scenario(shimModule)).toEqual(await scenario(nodeModule))
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setImmediate(resolve)) }

describe('the statics', () => {
  it('have the names, lengths and attributes of Node', () => {
    const keys = ['on', 'getEventListeners', 'getMaxListeners', 'setMaxListeners', 'addAbortListener', 'errorMonitor', 'captureRejectionSymbol', 'usingDomains', 'captureRejections', 'EventEmitterAsyncResource', 'kMaxEventTargetListeners', 'kMaxEventTargetListenersWarned']
    same((events) => keys.map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(events, key) as PropertyDescriptor
      const value = descriptor.value as { name?: string, length?: number } | undefined
      return [key, typeof value, value?.name, value?.length, descriptor.enumerable, descriptor.writable, descriptor.configurable, typeof descriptor.get, typeof descriptor.set]
    }))
  })

  it('are the properties of one function that is the module, in the names Node lists as its own', () => {
    same((events) => Object.getOwnPropertyNames(events).sort())
    same((events) => Object.keys(events).sort())
    expect(ShimEvents).toBe(ShimEvents.EventEmitter)
  })

  it('give the symbols Node gives: a described errorMonitor and the registered nodejs.rejection', () => {
    same((events) => [events.errorMonitor.description, Symbol.keyFor(events.errorMonitor), events.captureRejectionSymbol.description, Symbol.keyFor(events.captureRejectionSymbol), events.captureRejectionSymbol === Symbol.for('nodejs.rejection'), events.usingDomains, events.kMaxEventTargetListeners.description, events.kMaxEventTargetListenersWarned.description])
  })
})

describe('a refusal', () => {
  it('is written as Node writes one run alone: the code in the first line of the stack and in String(error), the base class as its constructor', () => {
    const error = attempt(() => shimModule.setMaxListeners(-1)) as { threw: { head: string, string: string, ctor: string } }
    expect(error.threw.ctor).toBe('RangeError')
    const raw = (() => { try { shimModule.setMaxListeners(-1) } catch (thrown) { return thrown as Error } return new Error('none') })()
    expect(String(raw.stack).split('\n')[0]).toBe('RangeError [ERR_OUT_OF_RANGE]: The value of "setMaxListeners" is out of range. It must be >= 0. Received -1')
    expect(String(raw)).toBe('RangeError [ERR_OUT_OF_RANGE]: The value of "setMaxListeners" is out of range. It must be >= 0. Received -1')
  })
})

describe('errorMonitor', () => {
  it('is heard before the error listeners, and alone it does not stop the throw', () => {
    same((events) => {
      const log: unknown[] = []
      const monitored = new events.EventEmitter()
      monitored.on(events.errorMonitor, (error: Error) => log.push(['monitor', error.message, monitored.listenerCount('error')]))
      monitored.on('error', (error: Error) => log.push(['handler', error.message]))
      log.push(monitored.emit('error', new Error('x')))
      const alone = new events.EventEmitter()
      alone.on(events.errorMonitor, (error?: Error) => log.push(['alone', error?.message]))
      log.push(attempt(() => alone.emit('error', new Error('y'))))
      log.push(alone.eventNames().map(String), alone.emit(events.errorMonitor), alone.emit('other'))
      return log
    })
  })

  it('gets the arguments of the error event, and once monitors are removed after the first', () => {
    same((events) => {
      const log: unknown[] = []
      const emitter = new events.EventEmitter()
      emitter.once(events.errorMonitor, (...args: unknown[]) => log.push(args.length, args[0]))
      emitter.on('error', () => {})
      emitter.emit('error', 'text', 2)
      emitter.emit('error', 'again')
      return log
    })
  })
})

describe('captureRejections', () => {
  it('is an accessor that takes only a boolean, and gives the default of a new emitter', () => {
    same((events) => {
      const log: unknown[] = []
      for (const bad of [5, 'true', undefined, null, 1]) log.push(attempt(() => { (events as unknown as { captureRejections: unknown }).captureRejections = bad }))
      const before = events.captureRejections
      ;(events as unknown as { captureRejections: boolean }).captureRejections = true
      const on = new events.EventEmitter()
      const own = Reflect.ownKeys(on).find((key) => String(key) === 'Symbol(kCapture)') as symbol | undefined
      log.push(events.captureRejections, own === undefined ? undefined : (on as unknown as Record<symbol, unknown>)[own])
      ;(events as unknown as { captureRejections: boolean }).captureRejections = false
      const off = new events.EventEmitter()
      log.push(events.captureRejections, own === undefined ? undefined : (off as unknown as Record<symbol, unknown>)[own], before)
      return log
    })
  })

  it('routes a rejection to the error event once switched on for every emitter', async () => {
    await sameAsync(async (events) => {
      const holder = events as unknown as { captureRejections: boolean }
      const log: unknown[] = []
      holder.captureRejections = true
      try {
        const emitter = new events.EventEmitter()
        emitter.on('error', (error: Error) => log.push(['error', error.message]))
        emitter.on('x', async () => { throw new Error('rejected') })
        emitter.emit('x')
        await settle()
      } finally {
        holder.captureRejections = false
      }
      return log
    })
  })
})

describe('on', () => {
  it('refuses what it cannot iterate as Node does, before anything is listened to', () => {
    same((events) => {
      const emitter = new events.EventEmitter()
      const aborted = AbortSignal.abort('why')
      const table: Array<[string, () => unknown]> = [
        ['1', () => events.on(emitter, 'x', 1 as never)],
        ['null', () => events.on(emitter, 'x', null as never)],
        ['[]', () => events.on(emitter, 'x', [] as never)],
        ['function', () => events.on(emitter, 'x', (() => {}) as never)],
        ['signal 1', () => events.on(emitter, 'x', { signal: 1 as never })],
        ['signal {}', () => events.on(emitter, 'x', { signal: {} as never })],
        ['signal null', () => events.on(emitter, 'x', { signal: null as never })],
        ['signal shaped', () => events.on(emitter, 'x', { signal: { aborted: false } as never }).constructor.name],
        ['aborted', () => events.on(emitter, 'x', { signal: AbortSignal.abort() })],
        ['aborted with a reason', () => events.on(emitter, 'x', { signal: aborted })],
        ['hwm 0', () => events.on(emitter, 'x', { highWaterMark: 0 })],
        ['hwm 1.5', () => events.on(emitter, 'x', { highWaterMark: 1.5 })],
        ['hwm a', () => events.on(emitter, 'x', { highWaterMark: 'a' as never })],
        ['hwm Infinity', () => events.on(emitter, 'x', { highWaterMark: Infinity })],
        ['hwm null', () => events.on(emitter, 'x', { highWaterMark: null as never }).constructor.name],
        ['lwm 0', () => events.on(emitter, 'x', { lowWaterMark: 0 })],
        ['lwm x', () => events.on(emitter, 'x', { lowWaterMark: 'x' as never })],
        ['spelled highWatermark', () => events.on(emitter, 'x', { highWatermark: 0 } as never)],
        ['spelled lowWatermark', () => events.on(emitter, 'x', { lowWatermark: 0 } as never)],
        ['undefined', () => events.on(undefined as never, 'x')],
        ['null emitter', () => events.on(null as never, 'x')],
        ['{}', () => events.on({} as never, 'x')],
        ['string', () => events.on('s' as never, 'x')],
        ['number', () => events.on(5 as never, 'x')],
        ['nothing', () => (events.on as () => unknown)()],
        ['close 5', () => events.on(emitter, 'x', { close: 5 as never }).constructor.name],
        ['only addEventListener', () => events.on({ addEventListener () {}, removeEventListener () {} } as never, 'x').constructor.name],
        ['only on', () => typeof events.on({ on () {} } as never, 'x').next]
      ]
      return table.map(([label, run]) => [label, attempt(run)])
    })
    // Whatever was refused, nothing is left listening.
    same((events) => {
      const emitter = new events.EventEmitter()
      attempt(() => events.on(emitter, 'x', { highWaterMark: 0 }))
      attempt(() => events.on(emitter, 'x', { signal: AbortSignal.abort() }))
      return emitter.eventNames()
    })
  })

  it('is the async iterator Node makes: its keys, its prototype, its watermark data, and listeners for the event and for error', async () => {
    await sameAsync(async (events) => {
      const emitter = new events.EventEmitter()
      const iterator = events.on(emitter, 'foo') as unknown as AsyncIterableIterator<unknown[]> & Record<symbol, { size: number, low: number, high: number, isPaused: boolean }>
      const watermark = iterator[Symbol.for('nodejs.watermarkData')] as { size: number, low: number, high: number, isPaused: boolean }
      const shape = [
        Reflect.ownKeys(iterator).map(String),
        Object.getPrototypeOf(iterator) === Object.getPrototypeOf(Object.getPrototypeOf((async function * () {}).prototype)),
        Object.getOwnPropertyNames(Object.getPrototypeOf(iterator)),
        Object.getOwnPropertyDescriptor(iterator, 'next') !== undefined && Object.keys(Object.getOwnPropertyDescriptor(iterator, 'next') as object),
        iterator[Symbol.asyncIterator]() === iterator,
        [iterator.next.name, iterator.next.length, (iterator.return as () => unknown).name, iterator.throw?.name, iterator.throw?.length],
        [watermark.size, watermark.low, watermark.high, watermark.isPaused],
        Object.keys(Object.getOwnPropertyDescriptor(iterator, Symbol.for('nodejs.watermarkData')) as object),
        emitter.eventNames(),
        emitter.listenerCount('foo'),
        emitter.listenerCount('error')
      ]
      await (iterator.return as () => Promise<unknown>)()
      return [shape, emitter.eventNames()]
    })
  })

  it('gives the events that came before a read in order, each as the array of its arguments, then waits', async () => {
    await sameAsync(async (events) => {
      const emitter = new events.EventEmitter()
      const iterator = events.on(emitter, 'foo')
      emitter.emit('foo', 1, 2)
      emitter.emit('foo')
      emitter.emit('foo', 'c')
      const log: unknown[] = []
      log.push(await iterator.next(), await iterator.next(), await iterator.next())
      const waiting = iterator.next()
      emitter.emit('foo', 'late')
      log.push(await waiting)
      return log
    })
  })

  it('answers each pending read in turn, and every read with done once it is returned', async () => {
    await sameAsync(async (events) => {
      const emitter = new events.EventEmitter()
      const iterator = events.on(emitter, 'foo')
      const first = iterator.next()
      const second = iterator.next()
      const third = iterator.next()
      emitter.emit('foo', 'one')
      emitter.emit('foo', 'two')
      const log: unknown[] = [await first, await second]
      log.push(await iterator.return!(), await third, await iterator.next(), emitter.eventNames())
      emitter.emit('foo', 'ignored')
      return log
    })
  })

  it("rejects the next read with an 'error' once, and then is done and listens to nothing", async () => {
    await sameAsync(async (events) => {
      const emitter = new events.EventEmitter()
      const iterator = events.on(emitter, 'foo')
      emitter.emit('foo', 1)
      emitter.emit('error', new Error('boom'))
      const log: unknown[] = [await iterator.next()]
      log.push(await attemptAsync(async () => await iterator.next()), await iterator.next(), emitter.eventNames())
      const waiting = events.on(emitter, 'foo')
      const read = attemptAsync(async () => await waiting.next())
      emitter.emit('error', new Error('while waiting'))
      log.push(await read, await waiting.next())
      return log.map((entry) => (entry as { threw?: unknown })?.threw === undefined ? entry : { threw: (entry as { threw: unknown }).threw })
    })
  })

  it('is thrown into with an Error that rejects the next read, and refuses anything else', async () => {
    await sameAsync(async (events) => {
      const emitter = new events.EventEmitter()
      const iterator = events.on(emitter, 'foo')
      const log: unknown[] = []
      for (const bad of [undefined, null, 0, '', 'text', {}, 5]) log.push(attempt(() => iterator.throw!(bad)))
      log.push(attempt(() => iterator.throw!(new Error('thrown in'))))
      log.push(await attemptAsync(async () => await iterator.next()), await iterator.next(), emitter.eventNames())
      return log
    })
  })

  it('ends on a close event, and listens for each of the close events given', async () => {
    await sameAsync(async (events) => {
      const emitter = new events.EventEmitter()
      const iterator = events.on(emitter, 'foo', { close: ['finish', 'end'] })
      const names = emitter.eventNames()
      emitter.emit('foo', 'a')
      emitter.emit('end')
      emitter.emit('foo', 'b')
      return [names, await iterator.next(), await iterator.next(), emitter.eventNames(), await iterator.next()]
    })
  })

  it('rejects with an AbortError carrying the signal reason when the signal aborts, and stops listening', async () => {
    await sameAsync(async (events) => {
      const emitter = new events.EventEmitter()
      const controller = new AbortController()
      const iterator = events.on(emitter, 'foo', { signal: controller.signal })
      const waiting = attemptAsync(async () => await iterator.next())
      controller.abort('stop')
      const log = [await waiting, emitter.eventNames(), await iterator.next()]
      const other = new AbortController()
      const queued = events.on(emitter, 'foo', { signal: other.signal })
      emitter.emit('foo', 'queued')
      other.abort()
      log.push(await queued.next(), await attemptAsync(async () => await queued.next()), await queued.next())
      return log
    })
  })

  it('pauses a stream-like emitter past the high watermark and resumes it below the low one', async () => {
    await sameAsync(async (events) => {
      const emitter = new events.EventEmitter() as InstanceType<Module['EventEmitter']> & { pause: () => void, resume: () => void }
      const log: unknown[] = []
      emitter.pause = () => log.push('pause')
      emitter.resume = () => log.push('resume')
      const iterator = events.on(emitter, 'data', { highWaterMark: 2, lowWaterMark: 1 }) as unknown as AsyncIterableIterator<unknown[]> & Record<symbol, { size: number, low: number, high: number, isPaused: boolean }>
      const watermark = iterator[Symbol.for('nodejs.watermarkData')] as { size: number, low: number, high: number, isPaused: boolean }
      for (let i = 0; i < 4; i++) emitter.emit('data', i)
      log.push([watermark.size, watermark.low, watermark.high, watermark.isPaused])
      for (let i = 0; i < 4; i++) {
        log.push(await iterator.next(), [watermark.size, watermark.isPaused])
      }
      return log
    })
  })

  it('reads the two spellings of a watermark, and iterates with for await', async () => {
    await sameAsync(async (events) => {
      const emitter = new events.EventEmitter() as InstanceType<Module['EventEmitter']> & { pause: () => void, resume: () => void }
      const log: unknown[] = []
      emitter.pause = () => log.push('pause')
      emitter.resume = () => log.push('resume')
      const iterator = events.on(emitter, 'data', { highWatermark: 1, lowWatermark: 1 } as never) as unknown as Record<symbol, { high: number, low: number }>
      log.push(iterator[Symbol.for('nodejs.watermarkData')]?.high, iterator[Symbol.for('nodejs.watermarkData')]?.low)
      const source = new events.EventEmitter()
      const controller = new AbortController()
      setImmediate(() => { source.emit('tick', 1); source.emit('tick', 2); controller.abort() })
      try {
        for await (const [value] of events.on(source, 'tick', { signal: controller.signal })) log.push(value)
      } catch (error) {
        log.push(seen(error))
      }
      return log
    })
  })

  it('iterates the events of a platform EventTarget, given as Event objects', async () => {
    await sameAsync(async (events) => {
      const target = new EventTarget()
      const iterator = events.on(target as never, 'ping')
      target.dispatchEvent(new Event('ping'))
      const first = await iterator.next()
      const waiting = iterator.next()
      target.dispatchEvent(new Event('ping'))
      const second = await waiting
      await iterator.return!()
      target.dispatchEvent(new Event('ping'))
      return [(first.value as Event[])[0]?.type, first.done, (second.value as Event[])[0]?.type, await iterator.next()]
    })
  })
})

describe('addAbortListener', () => {
  it('refuses a missing signal and a listener that is no function as Node does', () => {
    same((events) => {
      const ok = new AbortController().signal
      const run = (signal: unknown, listener: unknown): unknown => attempt(() => (events.addAbortListener as (s: unknown, l: unknown) => unknown)(signal, listener))
      return [run(undefined, () => {}), run(null, () => {}), run({}, () => {}), run(5, () => {}), run(ok, 5), run(ok, undefined), run(5, 5), run({ aborted: false }, () => {})]
    })
  })

  it('returns a disposable with only Symbol.dispose, which removes the listener', () => {
    same((events) => {
      const controller = new AbortController()
      const calls: string[] = []
      const disposable = events.addAbortListener(controller.signal, () => calls.push('a')) as unknown as Record<symbol, () => void>
      const keys = Reflect.ownKeys(disposable).map(String)
      const dispose = disposable[Symbol.dispose] as () => void
      const shape = [keys, Object.getPrototypeOf(disposable), dispose.name, dispose.length, Object.keys(Object.getOwnPropertyDescriptor(disposable, Symbol.dispose) as object)]
      const removed = events.addAbortListener(controller.signal, () => calls.push('removed')) as unknown as Record<symbol, () => void>
      ;(removed[Symbol.dispose] as () => void)()
      controller.abort()
      return [shape, calls]
    })
  })

  it('calls the listener on abort, once, and in a microtask when the signal was already aborted', async () => {
    await sameAsync(async (events) => {
      const log: unknown[] = []
      const controller = new AbortController()
      events.addAbortListener(controller.signal, () => log.push('first'))
      events.addAbortListener(controller.signal, () => log.push('second'))
      controller.abort()
      controller.abort()
      log.push('after abort')
      events.addAbortListener(AbortSignal.abort(), () => log.push('already aborted'))
      log.push('after add')
      await Promise.resolve()
      log.push('after a tick')
      const disposed = events.addAbortListener(AbortSignal.abort(), () => log.push('already aborted, disposed')) as unknown as Record<symbol, () => void>
      ;(disposed[Symbol.dispose] as () => void)()
      await settle()
      return log
    })
  })
})

describe('an abort listener of events', () => {
  const stopped = async (events: Module): Promise<unknown[]> => {
    const log: unknown[] = []
    const controller = new AbortController()
    controller.signal.addEventListener('abort', (event) => { event.stopImmediatePropagation(); log.push('earlier') })
    events.addAbortListener(controller.signal, () => log.push('addAbortListener'))
    const iterator = events.on(new events.EventEmitter(), 'x', { signal: controller.signal })
    const read = attemptAsync(async () => await iterator.next())
    controller.abort()
    log.push(await Promise.race([read.then(() => 'on ended'), settle().then(() => 'on still waiting')]))
    return log
  }

  it('is stopped by an earlier listener calling stopImmediatePropagation, which only Node can resist', async () => {
    expect(await stopped(nodeModule)).toEqual(['earlier', 'addAbortListener', 'on ended'])
    expect(await stopped(shimModule)).toEqual(['earlier', 'on still waiting'])
  })
})

describe('getEventListeners', () => {
  it('lists the listeners of an emitter as listeners() does, a copy each time', () => {
    same((events) => {
      const emitter = new events.EventEmitter()
      const f = (): void => {}
      emitter.on('a', f)
      emitter.once('a', f)
      emitter.prependListener('a', function g () {})
      const found = events.getEventListeners(emitter, 'a')
      return [found.map((listener) => `${listener.name}:${String(listener === f)}`), events.getEventListeners(emitter, 'none'), found === events.getEventListeners(emitter, 'a'), events.getEventListeners(emitter, undefined as never)]
    })
  })

  it('asks anything with a listeners function, and refuses what is neither an emitter nor a target', () => {
    same((events) => {
      const get = events.getEventListeners as (value: unknown, type: unknown) => unknown
      return [
        attempt(() => get({ listeners (type: string) { return ['L', type] } }, 'a')),
        attempt(() => get(undefined, 'a')),
        attempt(() => get(null, 'a')),
        attempt(() => get({}, 'a')),
        attempt(() => get(5, 'a')),
        attempt(() => get('abc', 'a'))
      ]
    })
  })

  it('cannot list the listeners of a platform EventTarget, so it answers an empty list for one, and still refuses a non-target', () => {
    const target = new EventTarget()
    target.addEventListener('x', () => {})
    expect(shimModule.getEventListeners(target as never, 'x')).toEqual([])
    expect(shimModule.getEventListeners(new AbortController().signal as never, 'abort')).toEqual([])
  })
})

describe('getMaxListeners and setMaxListeners', () => {
  it('read the count of an emitter, its own or the default', () => {
    same((events) => {
      const own = new events.EventEmitter()
      own.setMaxListeners(3)
      const unlimited = new events.EventEmitter()
      unlimited.setMaxListeners(0)
      const get = events.getMaxListeners as (value: unknown) => unknown
      return [
        events.getMaxListeners(new events.EventEmitter()), events.getMaxListeners(own), events.getMaxListeners(unlimited),
        events.getMaxListeners(new EventTarget() as never), events.getMaxListeners(new AbortController().signal as never),
        attempt(() => get(undefined)), attempt(() => get(null)), attempt(() => get({})), attempt(() => get(5)), attempt(() => get('abc')),
        get({ getMaxListeners () { return 99 }, _maxListeners: 7 }), get({ getMaxListeners () { return 99 } }),
        get({ [events.kMaxEventTargetListeners]: 12 })
      ]
    })
  })

  it('set the default of every emitter with no target, validating as Node does, and read back what they set', () => {
    same((events) => {
      const log: unknown[] = []
      const set = events.setMaxListeners as (n?: unknown, ...targets: unknown[]) => unknown
      const original = events.defaultMaxListeners
      try {
        for (const bad of [-1, 'a', NaN, null]) log.push(attempt(() => set(bad)))
        set(15)
        log.push(events.defaultMaxListeners, new events.EventEmitter().getMaxListeners())
        set(0)
        log.push(events.defaultMaxListeners)
        set(Infinity)
        log.push(events.defaultMaxListeners)
        set()
        log.push(events.defaultMaxListeners)
      } finally {
        events.defaultMaxListeners = original
      }
      return log
    })
  })

  it('set the count of each emitter and target given, refuse the first that is neither, and keep the ones before it', () => {
    same((events) => {
      const set = events.setMaxListeners as (n?: unknown, ...targets: unknown[]) => unknown
      const emitter = new events.EventEmitter()
      const target = new EventTarget()
      const defaulted = new events.EventEmitter()
      const fake: number[] = []
      const afterBad = new events.EventEmitter()
      return [
        set(3, emitter, target), emitter.getMaxListeners(), events.getMaxListeners(target as never),
        set(undefined, defaulted), defaulted.getMaxListeners(),
        attempt(() => set(3, {})), attempt(() => set(3, undefined)), attempt(() => set(3, null)), attempt(() => set(3, 5)),
        attempt(() => set(3, afterBad, {})), afterBad.getMaxListeners(),
        set(4, { setMaxListeners (n: number) { fake.push(n) } }), fake,
        attempt(() => set(-1, emitter)), emitter.getMaxListeners()
      ]
    })
  })

  it('have the names and lengths of Node', () => {
    same((events) => [events.setMaxListeners.name, events.setMaxListeners.length, events.getMaxListeners.name, events.getMaxListeners.length, events.getEventListeners.name, events.getEventListeners.length, events.addAbortListener.name, events.addAbortListener.length, events.on.name, events.on.length])
  })

  it('keep the count of a platform EventTarget under the symbols Node uses, though the page never warns', () => {
    const target = new EventTarget()
    shimModule.setMaxListeners(6, target as never)
    expect(shimModule.getMaxListeners(target as never)).toBe(6)
    expect((target as unknown as Record<symbol, unknown>)[shimModule.kMaxEventTargetListeners]).toBe(6)
    expect((target as unknown as Record<symbol, unknown>)[shimModule.kMaxEventTargetListenersWarned]).toBe(false)
  })
})

describe('EventEmitterAsyncResource', () => {
  it('is a class extending EventEmitter, built once, with the members of Node', () => {
    same((events) => {
      const Class = events.EventEmitterAsyncResource
      return [
        Class.name, Class.length, Object.getPrototypeOf(Class) === events.EventEmitter, Object.getOwnPropertyNames(Class), Object.getOwnPropertyNames(Class.prototype),
        String(Class).slice(0, 40), events.EventEmitterAsyncResource === Class,
        ['asyncId', 'triggerAsyncId', 'asyncResource', 'emit', 'emitDestroy'].map((key) => {
          const descriptor = Object.getOwnPropertyDescriptor(Class.prototype, key) as PropertyDescriptor
          return [key, Object.keys(descriptor), descriptor.enumerable]
        })
      ]
    })
  })

  it('needs a name from options when made directly, takes a string or a subclass name, and checks options as Node does', () => {
    same((events) => {
      const Class = events.EventEmitterAsyncResource as unknown as new (options?: unknown) => { asyncResource: { constructor: { name: string } }, emitDestroy: () => void }
      class Sub extends Class {}
      return [
        attempt(() => new Class()), attempt(() => new Class(undefined)), attempt(() => new Class({})), attempt(() => new Class({ name: 5 })),
        attempt(() => new Class('Foo').asyncResource.constructor.name), attempt(() => new Class({ name: 'Foo' }).asyncResource.constructor.name),
        attempt(() => new Sub().asyncResource.constructor.name), attempt(() => String(new Sub().constructor.name)),
        attempt(() => (Class as unknown as () => unknown)())
      ]
    })
  })

  it('is an EventEmitter of the same own state as Node makes, and emits as one', () => {
    same((events) => {
      const Class = events.EventEmitterAsyncResource as unknown as new (options?: unknown) => InstanceType<Module['EventEmitter']> & { asyncId: number, triggerAsyncId: number, asyncResource: { eventEmitter: unknown, asyncId: () => number }, emitDestroy: () => void }
      const emitter = new Class({ name: 'Foo', triggerAsyncId: 77, requireManualDestroy: true })
      const got: unknown[] = []
      emitter.on('x', function (this: unknown, ...args: unknown[]) { got.push([this === emitter, args]) })
      return [
        emitter instanceof events.EventEmitter, Object.keys(emitter), Reflect.ownKeys(emitter).map(String), emitter.constructor.name,
        emitter.triggerAsyncId, typeof emitter.asyncId, emitter.asyncId === emitter.asyncResource.asyncId(), emitter.asyncResource.eventEmitter === emitter,
        emitter.emit('x', 1, 2), emitter.emit('nothing'), got, emitter.emitDestroy(),
        attempt(() => new Class('F').emit('error', new Error('boom')))
      ]
    })
  })

  it('refuses a getter or emit on something that is not one, naming the private member as the engine does', () => {
    same((events) => {
      const Class = events.EventEmitterAsyncResource
      return [
        attempt(() => (Object.getOwnPropertyDescriptor(Class.prototype, 'asyncId') as { get: () => unknown }).get.call({})),
        attempt(() => (Class.prototype.emit as (this: unknown, name: string) => unknown).call({}, 'x'))
      ]
    })
  })

  it('runs each listener in the async context of the one that made it', () => {
    const run = (events: Module, Storage: typeof NodeLocalStorage, executionAsyncId: () => number): unknown => {
      const storage = new Storage<string>()
      const Class = events.EventEmitterAsyncResource as unknown as new (options?: unknown) => InstanceType<Module['EventEmitter']> & { asyncId: number }
      const emitter = storage.run('S', () => new Class('Foo'))
      const seenInside: unknown[] = []
      emitter.on('x', () => seenInside.push(storage.getStore(), executionAsyncId() === emitter.asyncId))
      emitter.emit('x')
      return [seenInside, storage.getStore() ?? null, executionAsyncId() === emitter.asyncId]
    }
    expect(run(shimModule, ShimLocalStorage as unknown as typeof NodeLocalStorage, shimExecutionAsyncId)).toEqual(run(nodeModule, NodeLocalStorage, nodeExecutionAsyncId))
  })
})

describe('usingDomains', () => {
  it('is false and an ordinary property', () => {
    same((events) => [events.usingDomains, Object.getOwnPropertyDescriptor(events, 'usingDomains'), (events.EventEmitter as unknown as { usingDomains: boolean }).usingDomains])
  })
})

describe('what both lanes of the module give together', () => {
  it('lets the module and its default share every static', () => {
    for (const [, events] of both) {
      expect(events.on).toBe(events.EventEmitter.on)
      expect(events.getEventListeners).toBe(events.EventEmitter.getEventListeners)
    }
  })
})
