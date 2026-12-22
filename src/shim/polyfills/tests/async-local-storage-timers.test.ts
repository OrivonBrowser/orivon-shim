// An `AsyncLocalStorage` store survives the timer functions of a page: `run` inside, a callback of `setTimeout`,
// `setInterval`, `setImmediate`, `process.nextTick` or `queueMicrotask` reads the store of the code that scheduled it,
// as it does in Node 24.11.1, which runs beside the shim here. A continuation after `await` or `.then` does not: the
// engine carries no context across it (no `AsyncContext`), and the last tests name that as the difference.

import nodeHooks from 'node:async_hooks'
import { promisify } from 'node:util'
import { setImmediate as nodeSleepImmediate, setTimeout as nodeSleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AsyncLocalStorage } from '../async-hooks.js'
import { timersWrapped } from '../async-hooks-timers.js'
import shimTimersPromises from '../timers-promises.js'

/** What the two classes share, typed once so a scenario can run over either. */
interface Storage {
  readonly name: string
  getStore: () => string | undefined
  run: <R, Args extends unknown[]>(store: string, fn: (...args: Args) => R, ...args: Args) => R
  exit: <R>(fn: () => R) => R
  enterWith: (store: string) => void
  disable: () => void
}
interface Impl {
  new (options?: { defaultValue?: string, name?: string }): Storage
  bind: <F extends (...args: never[]) => unknown>(fn: F) => F
  snapshot: () => <R>(fn: () => R) => R
}

const NODE = nodeHooks.AsyncLocalStorage as unknown as Impl
const SHIM = AsyncLocalStorage as unknown as Impl

const sleep = async (ms: number): Promise<void> => { await new Promise<void>((resolve) => setTimeout(resolve, ms)) }

// Vitest puts back, a tick after each call to its runner, the `process.nextTick` it found: a wrapper installed in that tick
// is undone before the test is over. One turn of the loop lets that tick pass, as a page has no such runner.
beforeEach(async () => { await new Promise<void>((resolve) => setImmediate(resolve)) })

const created: Storage[] = []
function make (Impl: Impl, options?: { defaultValue?: string, name?: string }): Storage {
  const storage = new Impl(options)
  created.push(storage)
  return storage
}
afterEach(() => { for (const storage of created.splice(0)) storage.disable() })

/** The lines `throughTimers` records before it is over: one for each callback, `args`, and `outside`. */
const THROUGH_TIMERS_LINES = 15

/** What each callback of each timer function reads, as `label=store` lines. */
async function throughTimers (Impl: Impl): Promise<string[]> {
  const als = make(Impl)
  const seen: string[] = []
  // Everything the scenario records is `EXPECTED` lines, the last of them in whichever callback runs last: the wait ends there, never on a fixed time.
  let finish!: () => void
  const finished = new Promise<void>((resolve) => { finish = resolve })
  const record = (line: string): void => { seen.push(line); if (seen.length === THROUGH_TIMERS_LINES) finish() }
  const note = (label: string): void => { record(`${label}=${String(als.getStore())}`) }
  als.run('S', () => {
    setTimeout((a: string, b: string) => { note('timeout'); record(`args ${a}${b}`) }, 1, 'p', 'q')
    let ticks = 0
    const interval = setInterval(() => { note(`interval ${++ticks}`); if (ticks === 2) clearInterval(interval) }, 1)
    setImmediate(() => { note('immediate') })
    process.nextTick(() => { note('tick') })
    queueMicrotask(() => { note('microtask') })
    als.exit(() => { setTimeout(() => { note('exit') }, 1) })
    als.run('T', () => { setTimeout(() => { note('nested run') }, 1) })
    setTimeout(() => { als.run('U', () => { note('run in a timer') }); note('after run in a timer') }, 1)
    setTimeout(() => { setTimeout(() => { note('timer made in a timer') }, 1) }, 1)
    setImmediate(() => { process.nextTick(() => { queueMicrotask(() => { note('tick in microtask in immediate') }) }) })
    const timer = setTimeout(() => { note('refreshed') }, 1)
    void timer
  })
  note('outside')
  await finished
  await new Promise<void>((resolve) => setImmediate(resolve))
  seen.push(`later, outside=${String(als.getStore())}`)
  return seen.sort()
}

describe('AsyncLocalStorage through the timer functions', () => {
  it('carries the store into the callback of every function that schedules one, as Node does', async () => {
    const mine = await throughTimers(SHIM)
    expect(mine).toEqual(await throughTimers(NODE))
    expect(mine).toEqual([
      'after run in a timer=S', 'args pq', 'exit=undefined', 'immediate=S', 'interval 1=S', 'interval 2=S', 'later, outside=undefined',
      'microtask=S', 'nested run=T', 'outside=undefined', 'refreshed=S', 'run in a timer=U', 'tick in microtask in immediate=S',
      'tick=S', 'timeout=S', 'timer made in a timer=S'
    ])
  })

  it('carries a store set with enterWith into what is scheduled after it, and not into what was scheduled before', async () => {
    const observe = async (Impl: Impl): Promise<string[]> => {
      const als = make(Impl)
      const seen: string[] = []
      // The first store set is what wraps the timer functions: a timer made before it is the page's own.
      als.run('warm-up', () => {})
      setTimeout(() => { seen.push(`before=${String(als.getStore())}`) }, 1)
      als.enterWith('E')
      setTimeout(() => { seen.push(`after=${String(als.getStore())}`) }, 1)
      seen.push(`sync=${String(als.getStore())}`)
      await sleep(30)
      als.disable()
      return seen
    }
    const mine = await observe(SHIM)
    expect(mine).toEqual(await observe(NODE))
    expect(mine).toEqual(['sync=E', 'before=undefined', 'after=E'])
  })

  it('keeps two storages apart, and a default value answers where no store was set', async () => {
    const observe = async (Impl: Impl): Promise<string[]> => {
      const a = make(Impl, { defaultValue: 'da' })
      const b = make(Impl)
      const seen: string[] = []
      a.run('A', () => { b.run('B', () => { setTimeout(() => { seen.push(`in=${String(a.getStore())}${String(b.getStore())}`) }, 1) }) })
      setTimeout(() => { seen.push(`out=${String(a.getStore())}${String(b.getStore())}`) }, 1)
      await sleep(30)
      return seen
    }
    const mine = await observe(SHIM)
    expect(mine).toEqual(await observe(NODE))
    expect(mine).toEqual(['in=AB', 'out=daundefined'])
  })

  it('disable() removes the store from the scope it is called in, for every callback scheduled in that scope, as Node does', async () => {
    const observe = async (Impl: Impl): Promise<string[]> => {
      const als = make(Impl)
      const other = make(Impl)
      const seen: string[] = []
      const note = (label: string, storage: Storage = als): void => { seen.push(`${label}=${String(storage.getStore())}`) }
      als.run('S', () => {
        setTimeout(() => { note('same scope, before disable') }, 1)
        als.disable()
        note('after disable')
        setTimeout(() => { note('same scope, after disable') }, 1)
      })
      other.run('O', () => {
        setTimeout(() => { note('outer scope', other) }, 1)
        other.run('I', () => { setTimeout(() => { note('inner scope', other) }, 1); other.disable() })
        note('back in outer', other)
      })
      await sleep(30)
      return seen.sort()
    }
    const mine = await observe(SHIM)
    expect(mine).toEqual(await observe(NODE))
    expect(mine).toEqual(['after disable=undefined', 'back in outer=O', 'inner scope=undefined', 'outer scope=O', 'same scope, after disable=undefined', 'same scope, before disable=undefined'])
  })

  it('answers Node\'s run and exit results, name and options', () => {
    for (const Impl of [SHIM, NODE]) {
      const als = make(Impl, { defaultValue: 'D', name: 'nm' })
      expect(als.getStore()).toBe('D')
      expect(als.name).toBe('nm')
      expect(als.exit(() => als.getStore())).toBe(undefined)
      expect(als.run('x', (a: number, b: number) => a + b, 1, 2)).toBe(3)
      expect(Reflect.ownKeys(als)).toEqual([])
      expect(make(Impl).name).toBe('')
    }
    const error = (Impl: Impl): string => { try { make(Impl, 1 as never); return 'no error' } catch (thrown) { return `${(thrown as Error).name} ${(thrown as { code: string }).code} ${(thrown as Error).message}` } }
    expect(error(SHIM)).toBe(error(NODE))
  })

  it('snapshot() and bind() carry the store to a later call, as an AsyncResource does', () => {
    for (const Impl of [SHIM, NODE]) {
      const als = make(Impl)
      const snapshot = als.run('snap', () => Impl.snapshot())
      const bound = als.run('bound', () => Impl.bind(() => als.getStore()))
      expect(snapshot(() => als.getStore())).toBe('snap')
      expect(bound()).toBe('bound')
      expect(snapshot.length).toBe(1)
    }
  })
})

// No build rewrote this file, so its awaits carry nothing: async-context/tests runs the same beside Node with a build.
describe('AsyncLocalStorage with no build that rewrites an await', () => {
  it('carries the store into a .then, and loses it after an await, where Node keeps both', async () => {
    const observe = async (Impl: Impl, timers: { setTimeout: (ms: number) => Promise<void>, setImmediate: () => Promise<void> }): Promise<string[]> => {
      const als = make(Impl)
      const seen: string[] = []
      await als.run('S', async () => { await null; seen.push(`await=${String(als.getStore())}`) })
      await als.run('S', () => Promise.resolve().then(() => { seen.push(`then=${String(als.getStore())}`) }))
      await als.run('S', async () => { await timers.setTimeout(1); seen.push(`timers/promises setTimeout=${String(als.getStore())}`) })
      await als.run('S', async () => { await timers.setImmediate(); seen.push(`timers/promises setImmediate=${String(als.getStore())}`) })
      await als.run('S', async () => { await promisify(setTimeout)(1); seen.push(`promisify(setTimeout)=${String(als.getStore())}`) })
      return seen
    }
    const node = await observe(NODE, { setTimeout: async (ms) => { await nodeSleep(ms) }, setImmediate: async () => { await nodeSleepImmediate() } })
    const shim = await observe(SHIM, { setTimeout: async (ms) => { await shimTimersPromises.setTimeout(ms) }, setImmediate: async () => { await shimTimersPromises.setImmediate() } })
    expect(node.every((line) => line.endsWith('=S'))).toBe(true)
    expect(shim.map((line) => line.replace(/=.*/, ''))).toEqual(node.map((line) => line.replace(/=.*/, '')))
    expect(shim).toEqual(node.map((line) => line.startsWith('then=') ? line : line.replace(/=.*/, '=undefined')))
  })

  it('wraps the timer functions only while a storage holds a store, and lets them go on the last disable()', () => {
    expect(timersWrapped()).toBe(false)
    const first = make(SHIM)
    const second = make(SHIM)
    first.run('a', () => {})
    expect(timersWrapped()).toBe(true)
    second.enterWith('b')
    first.disable()
    expect(timersWrapped()).toBe(true)
    second.disable()
    expect(timersWrapped()).toBe(false)
  })
})
