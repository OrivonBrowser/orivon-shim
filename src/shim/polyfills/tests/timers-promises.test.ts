// `timers/promises` against Node 24.11.1's own module beside it: every argument error, the rejections and the one throw, the
// AbortError's shape, what the abort listener does, `setInterval`'s ticks and `scheduler`. Timer behaviour that Node's own
// module cannot show (it does not read `globalThis.setTimeout`) is held to a clock the test moves.

import { getEventListeners } from 'node:events'
import { stat } from 'node:fs'
import * as nodeTimers from 'node:timers'
import nodeModule from 'node:timers/promises'
import * as nodePromises from 'node:timers/promises'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import timersModule, * as namedExports from '../timers-promises.js'
import timers from '../timers.js'

const shim = namedExports as unknown as typeof nodePromises
const node = nodePromises

interface Outcome { how: 'resolved' | 'rejected' | 'thrown', name?: string, code?: unknown, message?: string, ctor?: string, instance?: boolean, own?: string[], enumerable?: string[], cause?: unknown }

function describeError (error: unknown): Omit<Outcome, 'how'> {
  const e = error as Error & { code?: unknown, cause?: unknown }
  return {
    name: e.name,
    code: e.code,
    message: e.message,
    ctor: e.constructor.name,
    instance: error instanceof Error,
    enumerable: Object.keys(e),
    cause: Object.hasOwn(e, 'cause') ? (e.cause instanceof Error ? `${e.cause.name}: ${e.cause.message}` : e.cause) : '(no cause)'
  }
}

/** What a call answers: the promise it settles, or what it throws at once. */
async function outcome (call: () => unknown): Promise<Outcome> {
  let pending: unknown
  try { pending = call() } catch (error) { return { how: 'thrown', ...describeError(error) } }
  try { await pending } catch (error) { return { how: 'rejected', ...describeError(error) } }
  return { how: 'resolved' }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('timers/promises, the module', () => {
  it('has the members Node has, in its order, and timers.promises is the module', () => {
    expect(Object.keys(timersModule)).toEqual(Object.keys(nodeModule))
    expect(Object.keys(timersModule)).toEqual(['setTimeout', 'setImmediate', 'setInterval', 'scheduler'])
    expect(timers.promises).toBe(timersModule)
    expect(Object.keys(nodeTimers.promises)).toEqual(Object.keys(timers.promises))
  })

  it.each(['setTimeout', 'setImmediate', 'setInterval'] as const)('%s has the name, length and kind Node\'s has', (name) => {
    expect(shim[name].name).toBe(node[name].name)
    expect(shim[name].length).toBe(node[name].length)
    expect(Object.prototype.toString.call(shim[name])).toBe(Object.prototype.toString.call(node[name]))
  })

  it('scheduler is an instance of a Scheduler class whose only own property is a symbol, with wait(delay, options) and yield()', () => {
    const own = Reflect.ownKeys(shim.scheduler)
    expect(own.map(String)).toEqual(Reflect.ownKeys(node.scheduler).map(String))
    expect(own.every((key) => typeof key === 'symbol')).toBe(true)
    const prototype = Object.getPrototypeOf(shim.scheduler) as object
    expect(Object.getPrototypeOf(node.scheduler).constructor.name).toBe('Scheduler')
    expect((prototype as { constructor: { name: string } }).constructor.name).toBe('Scheduler')
    expect(Reflect.ownKeys(prototype)).toEqual(Reflect.ownKeys(Object.getPrototypeOf(node.scheduler)))
    for (const method of ['wait', 'yield'] as const) {
      const mine = Object.getOwnPropertyDescriptor(prototype, method)!
      const theirs = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node.scheduler), method)!
      expect({ ...mine, value: undefined }).toEqual({ ...theirs, value: undefined })
      expect([shim.scheduler[method].name, shim.scheduler[method].length]).toEqual([node.scheduler[method].name, node.scheduler[method].length])
    }
    expect(inspect(shim.scheduler)).toBe(inspect(node.scheduler))
    expect(shim.scheduler.wait.length).toBe(2)
    expect(shim.scheduler.yield.length).toBe(0)
  })
})

describe('timers/promises, arguments', () => {
  const signalAborted = (): { signal: AbortSignal } => ({ signal: AbortSignal.abort('why') })
  const cases: Array<[string, (m: typeof nodePromises) => unknown]> = [
    ['delay is a string', (m) => m.setTimeout('a' as never)],
    ['delay is a numeric string', (m) => m.setTimeout('5' as never)],
    ['delay is null', (m) => m.setTimeout(null as never)],
    ['delay is NaN', (m) => m.setTimeout(NaN, 1)],
    ['delay is undefined', (m) => m.setTimeout(undefined, 'v')],
    ['options is null', (m) => m.setTimeout(1, 1, null as never)],
    ['options is an array', (m) => m.setTimeout(1, 1, [] as never)],
    ['options is a number', (m) => m.setTimeout(1, 1, 5 as never)],
    ['options is a string', (m) => m.setTimeout(1, 1, 'x' as never)],
    ['signal is a number', (m) => m.setTimeout(1, 1, { signal: 1 as never })],
    ['signal is a plain object', (m) => m.setTimeout(1, 1, { signal: {} as never })],
    ['signal is null', (m) => m.setTimeout(1, 1, { signal: null as never })],
    ['signal is any object with aborted', (m) => m.setTimeout(1, 1, { signal: { aborted: false, addEventListener () {}, removeEventListener () {} } as never })],
    ['ref is a number', (m) => m.setTimeout(1, 1, { ref: 1 as never })],
    ['ref is null', (m) => m.setTimeout(1, 1, { ref: null as never })],
    ['ref is undefined', (m) => m.setTimeout(1, 1, { ref: undefined })],
    ['ref is false', (m) => m.setTimeout(1, 1, { ref: false })],
    ['setTimeout of an aborted signal', (m) => m.setTimeout(1, 1, signalAborted())],
    ['setTimeout with a delay and an aborted signal', (m) => m.setTimeout('x' as never, 1, signalAborted())],
    ['setImmediate options is null', (m) => m.setImmediate(1, null as never)],
    ['setImmediate options is an array', (m) => m.setImmediate(1, [] as never)],
    ['setImmediate signal is a number', (m) => m.setImmediate(1, { signal: 1 as never })],
    ['setImmediate ref is a string', (m) => m.setImmediate(1, { ref: 'x' as never })],
    ['setImmediate ref is false', (m) => m.setImmediate(1, { ref: false })],
    ['setImmediate of an aborted signal', (m) => m.setImmediate(1, signalAborted())],
    ['scheduler.wait with signal 1', (m) => m.scheduler.wait(1, { signal: 1 as never })],
    ['scheduler.wait with a string', (m) => m.scheduler.wait('x' as never)],
    ['scheduler.wait with options null', (m) => m.scheduler.wait(1, null as never)],
    ['scheduler.wait with nothing', (m) => (m.scheduler as unknown as { wait: () => Promise<void> }).wait()],
    ['scheduler.wait on another this', (m) => m.scheduler.wait.call({} as never, 1)],
    ['scheduler.yield on another this', (m) => m.scheduler.yield.call({} as never)],
    ['scheduler.yield', (m) => m.scheduler.yield()],
    ['new Scheduler', (m) => new (Object.getPrototypeOf(m.scheduler).constructor as new () => unknown)()]
  ]

  it.each(cases)('%s: settles or throws as Node\'s does', async (_label, call) => {
    const keepAlive = globalThis.setInterval(() => {}, 1000)
    try {
      const [mine, theirs] = [await outcome(() => call(shim)), await outcome(() => call(node))]
      expect(mine).toEqual(theirs)
    } finally { globalThis.clearInterval(keepAlive) }
  })

  it.each([
    ['delay is a string', (m: typeof nodePromises) => m.setInterval('a' as never)],
    ['options is null', (m: typeof nodePromises) => m.setInterval(1, 1, null as never)],
    ['signal is a number', (m: typeof nodePromises) => m.setInterval(1, 1, { signal: 1 as never })],
    ['ref is a string', (m: typeof nodePromises) => m.setInterval(1, 1, { ref: 'x' as never })],
    ['signal already aborted', (m: typeof nodePromises) => m.setInterval(1, 1, { signal: AbortSignal.abort('r') })]
  ])('setInterval %s: the first next() rejects, and the call itself throws nothing', async (_label, call) => {
    const start = async (m: typeof nodePromises): Promise<Outcome> => {
      let iterator: AsyncGenerator<unknown>
      try { iterator = call(m) as AsyncGenerator<unknown> } catch (error) { return { how: 'thrown', ...describeError(error) } }
      try { await iterator.next() } catch (error) { return { how: 'rejected', ...describeError(error) } }
      return { how: 'resolved' }
    }
    const mine = await start(shim)
    expect(mine.how).toBe('rejected')
    expect(mine).toEqual(await start(node))
  })
})

describe('timers/promises, the abort error', () => {
  it('is Node\'s AbortError: a class of its own, with Node\'s own properties in Node\'s order and the signal\'s reason as its cause', async () => {
    const keepAlive = globalThis.setInterval(() => {}, 1000)
    try {
      const grab = async (m: typeof nodePromises): Promise<Error & { code: string }> => {
        const controller = new AbortController()
        const pending = m.setTimeout(100_000, 1, { signal: controller.signal })
        controller.abort('later')
        return await pending.then(() => { throw new Error('resolved') }, (error: Error & { code: string }) => error)
      }
      const [mine, theirs] = [await grab(shim), await grab(node)]
      expect(Reflect.ownKeys(mine).map(String)).toEqual(Reflect.ownKeys(theirs).map(String))
      expect(Object.keys(mine)).toEqual(['code', 'name'])
      expect(mine.cause).toBe('later')
      expect(mine.constructor.name).toBe('AbortError')
      expect(mine.constructor.name).toBe(theirs.constructor.name)
      expect(mine).toBeInstanceOf(Error)
      expect(Object.getPrototypeOf(mine)).not.toBe(Error.prototype)
      expect(Object.getPrototypeOf(Object.getPrototypeOf(mine))).toBe(Error.prototype)
      expect({ name: mine.name, code: mine.code, message: mine.message, string: String(mine) }).toEqual({ name: theirs.name, code: theirs.code, message: theirs.message, string: String(theirs) })
      expect(mine.stack?.split('\n')[0]).toBe(theirs.stack?.split('\n')[0])
      for (const key of ['message', 'cause', 'code', 'name'] as const) {
        const [a, b] = [Object.getOwnPropertyDescriptor(mine, key), Object.getOwnPropertyDescriptor(theirs, key)]
        expect({ ...a, value: undefined }).toEqual({ ...b, value: undefined })
      }
    } finally { globalThis.clearInterval(keepAlive) }
  })

  it('carries the reason of a signal that was aborted before the call, and one that aborts an immediate', async () => {
    const reason = new Error('boom')
    const early = await shim.setTimeout(1, 1, { signal: AbortSignal.abort(reason) }).catch((error: Error) => error)
    expect((early as Error).cause).toBe(reason)
    const controller = new AbortController()
    const pending = shim.setImmediate('v', { signal: controller.signal })
    controller.abort(reason)
    const late = await pending.catch((error: Error) => error)
    expect(late).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' })
    expect((late as Error).cause).toBe(reason)
    const defaulted = await shim.setTimeout(1, 1, { signal: AbortSignal.abort() }).catch((error: Error) => error)
    expect((defaulted as Error).cause).toBeInstanceOf(DOMException)
  })
})

describe('timers/promises, the abort listener', () => {
  it('is on the signal while the timer is pending and gone once it fires, resolves or aborts', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const { signal } = controller
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
    const fired = shim.setTimeout(10, 'v', { signal })
    expect(getEventListeners(signal, 'abort')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(10)
    await expect(fired).resolves.toBe('v')
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
    controller.abort()

    const second = new AbortController()
    const aborted = shim.setTimeout(10, 'v', { signal: second.signal }).catch((error: Error) => error)
    second.abort()
    expect(await aborted).toMatchObject({ code: 'ABORT_ERR' })
    expect(getEventListeners(second.signal, 'abort')).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an abort that comes after the timer fired does not reject the promise', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const pending = shim.setTimeout(5, 'done', { signal: controller.signal })
    await vi.advanceTimersByTimeAsync(5)
    controller.abort()
    await expect(pending).resolves.toBe('done')
  })

  it('an aborted setImmediate cancels the immediate', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const pending = shim.setImmediate('v', { signal: controller.signal }).catch((error: Error) => error)
    expect(vi.getTimerCount()).toBe(1)
    controller.abort()
    expect(await pending).toMatchObject({ name: 'AbortError' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('timers/promises, the timers', () => {
  it('starts its timers through the page\'s own functions, read when they are called', async () => {
    const made: unknown[] = []
    const real = globalThis.setTimeout
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number) => { made.push(['timeout', delay]); return real(callback, 0) }) as never)
    const immediate = vi.spyOn(globalThis, 'setImmediate')
    await shim.setTimeout(25, 'v')
    await shim.setImmediate('v')
    expect(made).toEqual([['timeout', 25]])
    expect(immediate).toHaveBeenCalledTimes(1)
  })

  it('ref: false unrefs the handle the page\'s timer returns, and the default leaves it', async () => {
    const unref = vi.fn()
    const handle = (callback: () => void): object => { queueMicrotask(callback); return { unref } }
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(handle as never)
    vi.spyOn(globalThis, 'setImmediate').mockImplementation(handle as never)
    await shim.setTimeout(1, 'v')
    await shim.setImmediate('v')
    expect(unref).not.toHaveBeenCalled()
    await shim.setTimeout(1, 'v', { ref: false })
    await shim.setImmediate('v', { ref: false })
    expect(unref).toHaveBeenCalledTimes(2)
  })

  it('a delay outside 1 to 2**31 - 1 is 1, and warns as Node warns (a negative number and a NaN once)', async () => {
    vi.resetModules()
    const fresh = await import('../timers-promises.js') as unknown as typeof nodePromises
    vi.useFakeTimers()
    const warnings: unknown[][] = []
    vi.spyOn(process, 'emitWarning').mockImplementation(((...args: unknown[]) => { warnings.push(args) }) as never)
    const real = vi.spyOn(globalThis, 'setTimeout')
    const first = fresh.setTimeout(2 ** 31, 'big')
    await vi.advanceTimersByTimeAsync(1)
    await expect(first).resolves.toBe('big')
    const second = fresh.setTimeout(-5, 'neg')
    await vi.advanceTimersByTimeAsync(1)
    await expect(second).resolves.toBe('neg')
    const third = fresh.setTimeout(-6, 'neg')
    await vi.advanceTimersByTimeAsync(1)
    await expect(third).resolves.toBe('neg')
    const fourth = fresh.setTimeout(NaN, 'nan')
    await vi.advanceTimersByTimeAsync(1)
    await expect(fourth).resolves.toBe('nan')
    const delays = real.mock.calls.map((call) => call[1])
    expect(delays).toEqual([1, 1, 1, 1])
    expect(warnings).toEqual([
      ['2147483648 does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.', 'TimeoutOverflowWarning'],
      ['-5 is a negative number.\nTimeout duration was set to 1.', 'TimeoutNegativeWarning'],
      ['NaN is not a number.\nTimeout duration was set to 1.', 'TimeoutNaNWarning']
    ])
  })

  it('resolves with the value, which a thenable decides', async () => {
    await expect(shim.setTimeout(1, { then: (resolve: (value: string) => void) => { resolve('adopted') } })).resolves.toBe('adopted')
    await expect(shim.setImmediate(Promise.resolve('inner'))).resolves.toBe('inner')
  })

  it('setImmediate runs before a zero-delay setTimeout scheduled from an I/O callback, as in Node', async () => {
    // From the main module or a promise continuation Node's own order of the two depends on whether a millisecond passed
    // before its loop reached the timers; from an I/O callback the immediate always runs first. Both pairs start there.
    const fromIo = async (pair: () => Promise<unknown>): Promise<void> => { await new Promise((resolve) => { stat('.', () => { resolve(pair()) }) }) }
    const order: string[] = []
    await fromIo(async () => await Promise.all([shim.setTimeout(0).then(() => order.push('timeout')), shim.setImmediate().then(() => order.push('immediate'))]))
    const theirs: string[] = []
    await fromIo(async () => await Promise.all([node.setTimeout(0).then(() => theirs.push('timeout')), node.setImmediate().then(() => theirs.push('immediate'))]))
    expect(theirs).toEqual(['immediate', 'timeout'])
    expect(order).toEqual(theirs)
  })
})

describe('timers/promises setInterval', () => {
  it('yields the value every interval, in order, and return() clears the timer', async () => {
    vi.useFakeTimers()
    const interval = shim.setInterval(10, 'tick') as unknown as AsyncGenerator<string, unknown, void>
    const first = interval.next()
    await vi.advanceTimersByTimeAsync(10)
    await expect(first).resolves.toEqual({ value: 'tick', done: false })
    expect(vi.getTimerCount()).toBe(1)
    const second = interval.next()
    await vi.advanceTimersByTimeAsync(10)
    await expect(second).resolves.toEqual({ value: 'tick', done: false })
    await expect(interval.return(undefined)).resolves.toEqual({ value: undefined, done: true })
    expect(vi.getTimerCount()).toBe(0)
    await expect(interval.next()).resolves.toEqual({ value: undefined, done: true })
  })

  it('counts the ticks the consumer was too busy to take, and hands them over without waiting', async () => {
    vi.useFakeTimers()
    const interval = shim.setInterval(10, 'tick') as unknown as AsyncGenerator<string, unknown, void>
    const first = interval.next()
    await vi.advanceTimersByTimeAsync(10)
    await first
    await vi.advanceTimersByTimeAsync(55)
    let taken = 0
    const done = (async () => { for (let i = 0; i < 5; i++) { await interval.next(); taken++ } })()
    await Promise.resolve()
    await done
    expect(taken).toBe(5)
    await interval.return(undefined)
  })

  it('ends with an AbortError, cause the reason, when the signal aborts, while waiting or between ticks', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const interval = shim.setInterval(10, 'tick', { signal: controller.signal }) as unknown as AsyncGenerator<string, unknown, void>
    const waiting = interval.next().catch((error: Error) => error)
    await Promise.resolve()
    controller.abort('stop')
    const error = await waiting as Error & { code: string }
    expect(error).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR', cause: 'stop' })
    await expect(interval.next()).resolves.toEqual({ value: undefined, done: true })
    expect(vi.getTimerCount()).toBe(0)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)

    const second = new AbortController()
    const between = shim.setInterval(10, 'tick', { signal: second.signal })
    const one = between.next()
    await vi.advanceTimersByTimeAsync(10)
    await one
    second.abort('later')
    await expect(between.next()).rejects.toMatchObject({ name: 'AbortError', cause: 'later' })
  })

  it('matches Node over real timers: ticks, a stop, and what return() does', async () => {
    const run = async (m: typeof nodePromises): Promise<unknown[]> => {
      const seen: unknown[] = []
      const controller = new AbortController()
      let count = 0
      try {
        for await (const value of m.setInterval(5, 'v', { signal: controller.signal })) {
          seen.push(value)
          if (++count === 3) controller.abort('enough')
        }
      } catch (error) { seen.push(describeError(error)) }
      const iterator = m.setInterval(5, 'w') as unknown as AsyncGenerator<string, unknown, void>
      seen.push(await iterator.next(), await iterator.return('r'), await iterator.next())
      return seen
    }
    expect(await run(shim)).toEqual(await run(node))
  })
})
