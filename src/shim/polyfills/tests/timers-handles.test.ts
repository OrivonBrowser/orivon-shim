// The handles of `setTimeout`, `setInterval` and `setImmediate` on a page are Node's `Timeout` and `Immediate`, because
// `installGlobals` installs the functions that return them over the page's own, whose handles are numbers. A Node library
// calls `.unref()` on one without looking (a server may do so on every incoming connection), and `timers` forwards to these
// functions at call time, so `require('timers')` returns the same objects.
//
// The page is stood in for by a clock a test moves, whose functions return numbers as a browser's do; `installGlobals`
// installs onto a throwaway object that holds them, as the page's window does.

import * as nodeTimers from 'node:timers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import timers, * as timersModule from '../timers.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type TimeoutHandle } from '../../globals.js'

interface Wait { at: number, every: number | undefined, run: () => void }

interface PageClock {
  /** The page's own functions: they answer numbers from 1. */
  natives: Record<string, unknown>
  advance: (ms: number) => void
  /** Every id the page's clear functions were handed. */
  cleared: unknown[]
  /** How many waits are running. */
  waiting: () => number
}

function pageClock (): PageClock {
  let now = 0
  let next = 1
  const waits = new Map<number, Wait>()
  const cleared: unknown[] = []
  const add = (run: () => void, ms: number | undefined, repeats: boolean): number => {
    const id = next++
    waits.set(id, { at: now + (ms ?? 0), every: repeats ? Math.max(ms ?? 0, 1) : undefined, run })
    return id
  }
  const clear = (id: unknown): void => {
    cleared.push(id)
    waits.delete(id as number)
  }
  const advance = (ms: number): void => {
    const until = now + ms
    for (;;) {
      const due = [...waits.entries()].filter(([, wait]) => wait.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
      if (due === undefined) break
      const [id, wait] = due
      now = wait.at
      if (wait.every === undefined) waits.delete(id)
      else wait.at = now + wait.every
      wait.run()
    }
    now = until
  }
  return {
    natives: {
      setTimeout: (run: () => void, ms?: number) => add(run, ms, false),
      clearTimeout: clear,
      setInterval: (run: () => void, ms?: number) => add(run, ms, true),
      clearInterval: clear
    },
    advance,
    cleared,
    waiting: () => waits.size
  }
}

type Installed = Required<Pick<GlobalsTarget, 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval' | 'setImmediate' | 'clearImmediate'>>

/** The page's window after the install: its timer functions are the shim's, over the clock's. */
function install (): PageClock & { target: Installed } {
  const clock = pageClock()
  const target = { ...clock.natives } as unknown as GlobalsTarget
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return { ...clock, target: target as Installed }
}

/** A macrotask after the immediates scheduled so far: they share one MessageChannel, whose messages arrive in order. */
async function afterImmediates (target: GlobalsTarget): Promise<void> {
  await new Promise<void>((resolve) => { target.setImmediate?.(resolve) })
}

const noop = (): void => {}

afterEach(() => { vi.unstubAllGlobals() })

describe('the Timeout setTimeout returns', () => {
  it('has ref and unref, which return the handle, and hasRef follows them', () => {
    const { target } = install()
    const handle = target.setTimeout(noop, 10)
    expect(typeof handle).toBe('object')
    expect(handle.hasRef()).toBe(true)
    expect(handle.unref()).toBe(handle)
    expect(handle.hasRef()).toBe(false)
    expect(handle.unref()).toBe(handle)
    expect(handle.hasRef()).toBe(false)
    expect(handle.ref()).toBe(handle)
    expect(handle.hasRef()).toBe(true)
  })

  it('is a Timeout, as Node names the class', () => {
    const { target } = install()
    expect(target.setTimeout(noop, 1).constructor.name).toBe('Timeout')
  })

  it('runs the callback once, with its arguments and the handle as this', () => {
    const { target, advance } = install()
    const calls: unknown[][] = []
    let self: unknown
    const handle = target.setTimeout(function (this: unknown, ...args: unknown[]) { self = this; calls.push(args) }, 10, 'a', 2)
    advance(9)
    expect(calls).toEqual([])
    advance(1)
    advance(100)
    expect(calls).toEqual([['a', 2]])
    expect(self).toBe(handle)
  })

  it('still fires once unref\'d: a page has no event loop to hold open', () => {
    const { target, advance } = install()
    const run = vi.fn()
    target.setTimeout(run, 10).unref()
    advance(10)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('refresh() starts the wait again with the same callback and delay, and returns the handle', () => {
    const { target, advance } = install()
    const run = vi.fn()
    const handle = target.setTimeout(run, 100)
    advance(60)
    expect(handle.refresh()).toBe(handle)
    advance(60)
    expect(run).not.toHaveBeenCalled()
    advance(40)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('refresh() brings a timeout that already fired back, each time', () => {
    const { target, advance, waiting } = install()
    const run = vi.fn()
    const handle = target.setTimeout(run, 10)
    advance(10)
    expect(run).toHaveBeenCalledTimes(1)
    expect(waiting()).toBe(0)
    handle.refresh()
    expect(waiting()).toBe(1)
    advance(10)
    expect(run).toHaveBeenCalledTimes(2)
    handle.refresh()
    advance(10)
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('refresh() leaves a cleared timeout cleared, as Node does', () => {
    const { target, advance } = install()
    const run = vi.fn()
    const handle = target.setTimeout(run, 10)
    target.clearTimeout(handle)
    expect(handle.refresh()).toBe(handle)
    advance(100)
    expect(run).not.toHaveBeenCalled()
  })

  it('refresh() of a pending timeout leaves one wait running, not two', () => {
    const { target, waiting } = install()
    const handle = target.setTimeout(noop, 10)
    handle.refresh().refresh()
    expect(waiting()).toBe(1)
  })

  it('close() clears the timer and returns the handle, and [Symbol.dispose] clears it too', () => {
    const { target, advance } = install()
    const run = vi.fn()
    const closed = target.setTimeout(run, 10)
    expect(closed.close()).toBe(closed)
    const disposed = target.setTimeout(run, 10)
    expect(disposed[Symbol.dispose]()).toBeUndefined()
    advance(100)
    expect(run).not.toHaveBeenCalled()
  })

  it('close() reaches the native clear the install captured, not the shim\'s own on the target', () => {
    const { target, cleared, waiting } = install()
    const handle = target.setTimeout(noop, 10)
    handle.close()
    expect(cleared).toHaveLength(1)
    expect(waiting()).toBe(0)
  })

  it('answers a numeric id from [Symbol.toPrimitive], the same after refresh and unlike another timer\'s', () => {
    const { target } = install()
    const first = target.setTimeout(noop, 10)
    const second = target.setTimeout(noop, 10)
    const id = first[Symbol.toPrimitive]()
    expect(typeof id).toBe('number')
    expect(+first).toBe(id)
    expect(`${first}`).toBe(String(id))
    first.refresh()
    first.unref()
    expect(+first).toBe(id)
    expect(+second).not.toBe(id)
  })

  it('takes its id from a counter of the shim\'s own, far above the page\'s, so a native clear of it clears nothing', () => {
    const { target, natives, waiting } = install()
    ;(natives['setTimeout'] as (run: () => void) => number)(noop)
    const handle = target.setTimeout(noop, 10)
    expect(+handle).toBeGreaterThanOrEqual(2 ** 30)
    ;(natives['clearTimeout'] as (id: unknown) => void)(+handle)
    expect(waiting()).toBe(2)
    target.clearTimeout(+handle)
    expect(waiting()).toBe(1)
  })
})

describe('clearTimeout and clearInterval', () => {
  it('clear by handle, by primitive id, and by string id', () => {
    const { target, advance } = install()
    const run = vi.fn()
    target.clearTimeout(target.setTimeout(run, 10))
    const byNumber = target.setTimeout(run, 10)
    target.clearTimeout(+byNumber)
    const byString = target.setTimeout(run, 10)
    target.clearTimeout(String(+byString))
    advance(100)
    expect(run).not.toHaveBeenCalled()
  })

  it('are interchangeable: a handle passed to clearInterval clears a timeout, and the other way round', () => {
    const { target, advance } = install()
    const run = vi.fn()
    target.clearInterval(target.setTimeout(run, 10))
    target.clearTimeout(target.setInterval(run, 10))
    target.clearInterval(+target.setTimeout(run, 10))
    target.clearTimeout(String(+target.setInterval(run, 10)))
    advance(100)
    expect(run).not.toHaveBeenCalled()
  })

  it('take a number the page\'s own functions issued, and hand it to them', () => {
    const { target, natives, advance, cleared } = install()
    const run = vi.fn()
    const issued = (natives['setTimeout'] as (run: () => void, ms: number) => number)(run, 10)
    target.clearTimeout(issued)
    expect(cleared).toEqual([issued])
    advance(100)
    expect(run).not.toHaveBeenCalled()
  })

  it('hand an object the shim did not make to the page\'s own function too, for a page whose timers return objects', () => {
    const { target, cleared } = install()
    const foreign = { id: 'a handle of another function' }
    target.clearTimeout(foreign)
    target.clearInterval(foreign)
    expect(cleared).toEqual([foreign, foreign])
  })

  it('do nothing for null, undefined, an id nothing holds, and a handle already cleared', () => {
    const { target, cleared } = install()
    const handle = target.setTimeout(noop, 10)
    target.clearTimeout(handle)
    cleared.length = 0
    for (const value of [null, undefined, handle, +handle, String(+handle), 'abc', 2 ** 30 + 999, true, noop]) {
      expect(() => { target.clearTimeout(value); target.clearInterval(value) }).not.toThrow()
    }
    expect(cleared).toEqual([])
  })

  it('leave another timer alone', () => {
    const { target, advance } = install()
    const kept = vi.fn()
    const first = target.setTimeout(noop, 10)
    target.setTimeout(kept, 10)
    target.clearTimeout(first)
    advance(10)
    expect(kept).toHaveBeenCalledTimes(1)
  })
})

describe('the Timeout setInterval returns', () => {
  it('repeats until it is cleared, with the arguments and the handle as this', () => {
    const { target, advance } = install()
    const calls: unknown[][] = []
    const selves = new Set<unknown>()
    const handle = target.setInterval(function (this: unknown, ...args: unknown[]) { selves.add(this); calls.push(args) }, 10, 'x')
    advance(35)
    expect(calls).toEqual([['x'], ['x'], ['x']])
    target.clearInterval(handle)
    advance(100)
    expect(calls).toHaveLength(3)
    expect([...selves]).toEqual([handle])
  })

  it('can clear itself from inside its callback', () => {
    const { target, advance, waiting } = install()
    let runs = 0
    const handle = target.setInterval(() => { if (++runs === 2) target.clearInterval(handle) }, 10)
    advance(100)
    expect(runs).toBe(2)
    expect(waiting()).toBe(0)
  })

  it('has the same members, and refresh() restarts the interval from now', () => {
    const { target, advance } = install()
    const run = vi.fn()
    const handle = target.setInterval(run, 10)
    expect(handle.unref().hasRef()).toBe(false)
    advance(6)
    expect(handle.refresh()).toBe(handle)
    advance(6)
    expect(run).not.toHaveBeenCalled()
    advance(4)
    expect(run).toHaveBeenCalledTimes(1)
    handle.close()
    advance(100)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('the Immediate setImmediate returns', () => {
  it('has ref, unref and hasRef, and runs with its arguments and itself as this', async () => {
    const { target } = install()
    const calls: unknown[][] = []
    let self: unknown
    const handle = target.setImmediate(function (this: unknown, ...args: unknown[]) { self = this; calls.push(args) }, 'a', 1)
    expect(typeof handle).toBe('object')
    expect(handle.constructor.name).toBe('Immediate')
    expect(handle.hasRef()).toBe(true)
    expect(handle.unref()).toBe(handle)
    expect(handle.hasRef()).toBe(false)
    expect(handle.ref()).toBe(handle)
    expect(handle.hasRef()).toBe(true)
    handle.unref()
    await afterImmediates(target)
    expect(calls).toEqual([['a', 1]])
    expect(self).toBe(handle)
  })

  it('is cleared by clearImmediate, by [Symbol.dispose], and by the number older code may hold', async () => {
    const { target } = install()
    const run = vi.fn()
    target.clearImmediate(target.setImmediate(run))
    target.setImmediate(run)[Symbol.dispose]()
    // The shim numbers its immediates from 1 and takes that number back.
    target.setImmediate(run)
    target.clearImmediate(3)
    target.setImmediate(run)
    target.clearImmediate(null)
    target.clearImmediate(undefined)
    target.clearImmediate({})
    await afterImmediates(target)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('still routes a throwing callback to the uncaught exception reporter', async () => {
    const reportError = vi.fn()
    const target = {} as GlobalsTarget
    installGlobals({ reportError, root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const boom = new Error('boom')
    target.setImmediate?.(() => { throw boom })
    await afterImmediates(target)
    expect(reportError).toHaveBeenCalledExactlyOnceWith(boom, 'setImmediate')
  })
})

describe('a callback that is not a function', () => {
  const values: unknown[] = [undefined, null, 'console.log(1)', 5, {}, [], new Map(), Symbol('s'), true]

  it('throws Node\'s ERR_INVALID_ARG_TYPE TypeError, in Node\'s words, from setTimeout, setInterval and setImmediate', () => {
    const { target, waiting } = install()
    const thrownBy = (call: (...args: unknown[]) => unknown, value: unknown): Error & { code?: string } | undefined => {
      try { call(value, 1) } catch (error) { return error as Error & { code?: string } }
      return undefined
    }
    for (const value of values) {
      for (const [name, shim, real] of [
        ['setTimeout', target.setTimeout, nodeTimers.setTimeout],
        ['setInterval', target.setInterval, nodeTimers.setInterval],
        ['setImmediate', target.setImmediate, nodeTimers.setImmediate]
      ] as const) {
        const expected = thrownBy(real as never, value)
        const thrown = thrownBy(shim as never, value)
        expect([name, thrown?.name, thrown?.code, thrown instanceof TypeError]).toEqual([name, 'TypeError', 'ERR_INVALID_ARG_TYPE', true])
        expect([name, thrown?.message]).toEqual([name, expected?.message])
      }
    }
    expect(waiting()).toBe(0)
  })

  it('schedules nothing, so a string a browser would evaluate never runs', () => {
    const { target, advance, waiting } = install()
    expect(() => target.setTimeout('globalThis.ran = true' as never, 1)).toThrow(TypeError)
    advance(10)
    expect(waiting()).toBe(0)
    expect((globalThis as { ran?: unknown }).ran).toBeUndefined()
  })
})

describe('the natives a handle drives', () => {
  it('are the global object\'s own for a target that holds none', () => {
    vi.useFakeTimers()
    try {
      const target = {} as GlobalsTarget
      installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
      const run = vi.fn()
      const handle = target.setTimeout?.(run, 50)
      vi.advanceTimersByTime(49)
      expect(run).not.toHaveBeenCalled()
      handle?.refresh()
      vi.advanceTimersByTime(49)
      expect(run).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(run).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('require(\'timers\') on a page that has the install', () => {
  // The module's own types are the page's globals', which answer a Node or a DOM handle; what it returns here is the shim's.
  const named = timersModule as unknown as Installed
  const exported = timers as unknown as Installed

  /** The page's globals are the shim's; the module reads them at the moment of each call. */
  function onPage (): PageClock {
    const page = install()
    for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate'] as const) vi.stubGlobal(name, page.target[name])
    return page
  }

  it('returns the same handles from setTimeout, setInterval and setImmediate, named and on the default export', () => {
    const { advance } = onPage()
    const run = vi.fn()
    for (const set of [named.setTimeout, exported.setTimeout]) {
      const handle = set(run, 10)
      expect(typeof handle).toBe('object')
      expect(handle.unref()).toBe(handle)
      expect(handle.hasRef()).toBe(false)
      expect(handle.constructor.name).toBe('Timeout')
    }
    for (const set of [named.setInterval, exported.setInterval]) {
      const handle = set(run, 10)
      expect(handle.unref().hasRef()).toBe(false)
      exported.clearInterval(handle)
    }
    for (const set of [named.setImmediate, exported.setImmediate]) {
      const handle = set(run)
      expect(handle.unref().hasRef()).toBe(false)
      expect(handle.constructor.name).toBe('Immediate')
      exported.clearImmediate(handle)
    }
    advance(10)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('clears with its own clearTimeout, by the handle or its id', () => {
    const { advance } = onPage()
    const run = vi.fn()
    exported.clearTimeout(exported.setTimeout(run, 10))
    named.clearTimeout(+named.setTimeout(run, 10))
    advance(100)
    expect(run).not.toHaveBeenCalled()
  })

  it('hands a library the object it unrefs without looking, as a server does on each incoming connection', () => {
    onPage()
    const server: { clearing?: TimeoutHandle } = {}
    server.clearing = exported.setTimeout(noop, 1000)
    expect(() => { server.clearing?.unref() }).not.toThrow()
    exported.clearTimeout(server.clearing)
  })
})
