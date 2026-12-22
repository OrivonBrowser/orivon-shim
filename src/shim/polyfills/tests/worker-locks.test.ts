// `worker_threads.locks`: a manager over the platform's `navigator.locks` where there is one, else a small manager of the
// realm, that answers as Node 24.11.1's own does. Each scenario runs against Node's `navigator.locks`, against the
// fallback and against the manager over a stand-in for the browser's, and the logs must be equal: ordering of shared and
// exclusive requests, `ifAvailable`, `steal`, `signal`, the `query()` shape, the callback's arguments and every argument
// error (their names, codes and messages). The manager over the platform's also holds the realm's liveness until the
// platform has called back.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { FORK_LIVENESS_SYMBOL } from '../../worker/symbols.js'
import { fallbackLockManager, lockManager, platformLockManager } from '../worker-locks.js'

type Held = { name: string, mode: string } | null
interface Manager {
  request (name: unknown, callback: (lock: Held) => unknown): Promise<unknown>
  request (name: unknown, options: Record<string, unknown>, callback: (lock: Held) => unknown): Promise<unknown>
  query (): Promise<{ held: Array<{ name: string, mode: string, clientId: string }>, pending: Array<{ name: string, mode: string, clientId: string }> }>
}
const asManager = (manager: unknown): Manager => manager as Manager
type Scenario = (locks: Manager, name: (base: string) => string) => Promise<unknown>

const tick = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** What a rejection is, as a program can tell it apart: the class, name, code and message. */
function described (error: unknown): unknown {
  const e = error as { name?: string, code?: unknown, message?: string, constructor?: { name?: string } }
  return { name: e.name, code: e.code, message: e.message, kind: e.constructor?.name }
}

async function outcome (run: () => Promise<unknown>): Promise<unknown> {
  try { return { ok: await run() } } catch (error) { return { threw: described(error) } }
}

/**
 * `query()` of the locks a scenario named, with the client id (which differs per manager) kept as a type. Node lists the
 * held locks in the order of its own table, not the order they were taken in, so they are compared by name; the pending
 * ones come in the order they were asked for in both.
 */
async function shape (locks: Manager, name: (base: string) => string): Promise<unknown> {
  const own = name('')
  const { held, pending } = await locks.query()
  const only = (list: Array<{ name: string, mode: string, clientId: string }>): Array<{ name: string, mode: string, clientId: string }> => list
    .filter((lock) => lock.name.startsWith(own)).map((lock) => ({ name: lock.name.slice(own.length), mode: lock.mode, clientId: typeof lock.clientId }))
  return { held: only(held).sort((a, b) => a.name < b.name ? -1 : 1), pending: only(pending) }
}

const scenarios: Record<string, Scenario> = {
  'runs exclusive requests in order and shared ones together, a shared one waiting behind an exclusive one': async (locks, n) => {
    const order: string[] = []
    const a = locks.request(n('o'), { mode: 'shared' }, async () => { order.push('a'); await tick(20); order.push('a end') })
    const b = locks.request(n('o'), async () => { order.push('b'); await tick(10); order.push('b end') })
    const c = locks.request(n('o'), { mode: 'shared' }, async () => { order.push('c') })
    const d = locks.request(n('o'), { mode: 'shared' }, async () => { order.push('d') })
    await Promise.all([a, b, c, d])
    const first = locks.request(n('p'), async () => { order.push('p1'); await tick(10); order.push('p1 end'); return 'v1' })
    const second = locks.request(n('p'), async () => { order.push('p2'); return 'v2' })
    const third = locks.request(n('q'), async () => { order.push('q') })
    return { order, values: await Promise.all([first, second, third]) }
  },
  'answers query() with the held and the pending locks, in the order they were taken and asked for': async (locks, n) => {
    const before = await shape(locks, n)
    let during: unknown
    let queued: unknown
    const holder = locks.request(n('x'), async () => { await tick(10) })
    const waiting = locks.request(n('x'), { mode: 'shared' }, () => 'late')
    const alone = locks.request(n('y'), { mode: 'shared' }, async (lock) => { during = await shape(locks, n); return [lock?.name.slice(n('').length), lock?.mode] })
    await Promise.resolve()
    queued = await shape(locks, n)
    const results = await Promise.all([holder, waiting, alone])
    return { before, queued, during, after: await shape(locks, n), results }
  },
  'calls the callback with one Lock that names itself, with no `this`, and resolves with its value': async (locks, n) => {
    const seen: unknown[] = []
    const value = await locks.request(n('l'), { mode: 'shared' }, function (this: unknown, ...args: unknown[]) {
      const lock = args[0] as { name: string, mode: string }
      seen.push({ count: args.length, name: lock.name.slice(n('').length), mode: lock.mode, tag: Object.prototype.toString.call(lock), own: Object.getOwnPropertyNames(lock), self: this === undefined })
      return { answer: 42 }
    })
    return { seen, value, sync: await locks.request(n('l2'), () => 5), none: await locks.request(n('l3'), async () => undefined) }
  },
  'calls back with null for ifAvailable where the lock is held, and with the lock where it is not': async (locks, n) => {
    const log: unknown[] = []
    await locks.request(n('ia'), async () => {
      log.push(await locks.request(n('ia'), { ifAvailable: true }, (lock) => lock))
      log.push(await locks.request(n('ia2'), { ifAvailable: true }, (lock) => lock === null ? 'null' : 'lock'))
    })
    await locks.request(n('sh'), { mode: 'shared' }, async () => {
      log.push(await locks.request(n('sh'), { mode: 'shared', ifAvailable: true }, (lock) => lock === null ? 'null' : 'lock'))
      log.push(await locks.request(n('sh'), { ifAvailable: true }, (lock) => lock === null ? 'null' : 'lock'))
    })
    return log
  },
  'lets steal take the name at once and reject the holder with an AbortError, before any request that was waiting': async (locks, n) => {
    const order: string[] = []
    let lost: unknown
    // The holder's callback outlives the theft by far more than a timer's granularity (about 16 ms on Windows), so
    // 'holder done' always comes after the thief and the waiting request have run, as it does in Node.
    const holder = locks.request(n('st'), async () => { await tick(300); order.push('holder done') }).catch((error: unknown) => { lost = described(error); order.push('holder rejected') })
    const waiting = locks.request(n('st'), async () => { order.push('waiting') })
    await tick(5)
    const thief = locks.request(n('st'), { steal: true }, async () => { order.push('steal'); await tick(10); order.push('steal end'); return 'stolen' })
    return { thief: await thief, order: (await Promise.all([holder, waiting]), order.slice(0, 4)), lost }
  },
  'rejects a pending request whose signal aborts with the signal\'s reason, and refuses one already aborted': async (locks, n) => {
    const controller = new AbortController()
    const hold = locks.request(n('sg'), () => tick(30))
    const waiting = locks.request(n('sg'), { signal: controller.signal }, () => 'never')
    controller.abort()
    const aborted = await outcome(() => waiting)
    await hold
    const custom = new AbortController()
    custom.abort(new Error('custom reason'))
    const afterGrant = new AbortController()
    const late = await locks.request(n('sg2'), { signal: afterGrant.signal }, async () => { afterGrant.abort(); return 'still ok' })
    return {
      aborted,
      preAbortedDefault: await outcome(() => locks.request(n('sg3'), { signal: AbortSignal.abort() }, () => 'x')),
      preAbortedCustom: await outcome(() => locks.request(n('sg3'), { signal: custom.signal }, () => 'x')),
      late
    }
  },
  'checks its arguments in Node\'s order, each failure a rejection with Node\'s class, code and message': async (locks, n) => {
    const request = locks.request.bind(locks) as unknown as (...args: unknown[]) => Promise<unknown>
    const cases: Array<[string, unknown[]]> = [
      ['no arguments', []],
      ['name only', [n('a')]],
      ['callback not a function', [n('a'), 5]],
      ['options and a callback not a function', [n('a'), {}, 5]],
      ['options only', [n('a'), { mode: 'shared' }]],
      ['hyphen', ['-a', () => 1]],
      ['Symbol name', [Symbol('s'), () => 1]],
      ['steal and ifAvailable', [n('a'), { steal: true, ifAvailable: true }, () => 1]],
      ['steal and shared', [n('a'), { steal: true, mode: 'shared' }, () => 1]],
      ['signal and steal', [n('a'), { steal: true, signal: new AbortController().signal }, () => 1]],
      ['signal and ifAvailable', [n('a'), { ifAvailable: true, signal: new AbortController().signal }, () => 1]],
      ['unknown mode', [n('a'), { mode: 'weird' }, () => 1]],
      ['string options', [n('a'), 'str', () => 1]],
      ['not a signal', [n('a'), { signal: {} }, () => 1]],
      ['a number as the signal', [n('a'), { signal: 1 }, () => 1]],
      ['null as the signal', [n('a'), { signal: null }, () => 1]],
      ['a function as the signal', [n('a'), { signal: () => 1 }, () => 1]],
      ['callback rejects', [n('b'), async () => { throw new Error('boom2') }]],
      ['callback throws and frees the name', [n('c'), () => { throw new Error('boom') }]]
    ]
    const log: Record<string, unknown> = {}
    for (const [label, args] of cases) {
      const name = typeof args[0] === 'string' ? args[0].slice(n('').length) : args[0] === undefined ? '' : typeof args[0]
      log[label] = { name, result: await outcome(() => request(...args)) }
    }
    return log
  }
}

async function run (locks: Manager, prefix: string): Promise<Record<string, unknown>> {
  const log: Record<string, unknown> = {}
  let count = 0
  for (const [label, scenario] of Object.entries(scenarios)) {
    const scope = `${prefix}${++count}:`
    log[label] = await outcome(() => scenario(locks, (base) => `${scope}${base}`))
  }
  return log
}

afterEach(() => {
  vi.unstubAllGlobals()
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.worker_threads.locks')]
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.worker_threads.platform-locks')]
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
})

/**
 * A stand-in for the browser's manager: it takes only the calls a browser takes (a string name, an options dictionary
 * with a valid mode and no excluded pair, a function) and answers anything else with Chromium's own kind of error, which
 * has no `code`, so a call that reaches it unchecked shows. Granted calls run through a manager of this realm.
 */
function browserLike (): { locks: Parameters<typeof platformLockManager>[0], illFormed: unknown[][] } {
  const inner = asManager(fallbackLockManager())
  const illFormed: unknown[][] = []
  const wellFormed = (args: unknown[]): boolean => {
    const [name, options, callback] = args as [unknown, Record<string, unknown> | undefined, unknown]
    if (args.length !== 3 || typeof name !== 'string' || name.startsWith('-') || typeof callback !== 'function' || typeof options !== 'object' || options === null) return false
    if (options.mode !== 'exclusive' && options.mode !== 'shared') return false
    if (Object.keys(options).some((key) => !['mode', 'ifAvailable', 'steal', 'signal'].includes(key))) return false
    return !(options.steal === true && (options.ifAvailable === true || options.mode === 'shared' || options.signal !== undefined))
  }
  return {
    illFormed,
    locks: {
      async request (name, options, callback) {
        if (!wellFormed([name, options, callback])) { illFormed.push([name, options, callback]); throw new TypeError("Failed to execute 'request' on 'LockManager': a call the browser refuses") }
        return await inner.request(name, options as Record<string, unknown>, callback as (lock: Held) => unknown)
      },
      query: async () => await inner.query()
    }
  }
}

describe('worker_threads.locks', () => {
  it('is one manager of the realm over the platform\'s navigator.locks where the page has one, named as Node\'s', () => {
    const manager = lockManager()
    expect(manager).toBe(lockManager())
    expect(manager).not.toBe((globalThis.navigator as unknown as { locks: unknown }).locks)
    expect(Object.prototype.toString.call(manager)).toBe('[object LockManager]')
    expect(manager.constructor.name).toBe('LockManager')
    expect(() => new (manager.constructor as new () => unknown)()).toThrow(TypeError)
    expect(manager.request.length).toBe(2)
    expect(manager.query.length).toBe(0)
  })

  it('is one manager of the realm, the same for every caller, where the page has none', () => {
    vi.stubGlobal('navigator', {})
    expect(lockManager()).toBe(lockManager())
    expect(Object.prototype.toString.call(lockManager())).toBe('[object LockManager]')
  })

  it('is a manager of the realm where the page\'s navigator.locks is null, as a DOM stand-in has it, and does not throw', () => {
    vi.stubGlobal('navigator', { locks: null })
    const manager = lockManager()
    expect(manager).not.toBeNull()
    expect(manager).toBe(lockManager())
    expect(Object.prototype.toString.call(manager)).toBe('[object LockManager]')
  })

  it('answers every scenario as Node\'s own LockManager does', async () => {
    const node = await run(asManager((globalThis.navigator as unknown as { locks: unknown }).locks), 'node')
    const fallback = await run(asManager(fallbackLockManager()), 'fallback')
    for (const label of Object.keys(scenarios)) expect(fallback[label], label).toEqual(node[label])
    const browser = browserLike()
    const over = await run(asManager(platformLockManager(browser.locks)), 'over')
    for (const label of Object.keys(scenarios)) expect(over[label], label).toEqual(node[label])
    expect(browser.illFormed).toEqual([])
  }, 20_000)

  describe('over the platform\'s manager, in a realm that can end on its own', () => {
    /** The realm's liveness as a thread publishes it, with the order of what it was asked and what happened. */
    function holdLiveness (): string[] {
      const log: string[] = []
      ;(globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL] = { ref: () => log.push('ref'), unref: () => log.push('unref') }
      return log
    }
    /** A browser whose grants come a moment after the call, as they come from another process. */
    const later = (outcome: 'grant' | 'refuse' | 'unavailable'): Parameters<typeof platformLockManager>[0] => ({
      request: async (name, _options, callback) => await new Promise((resolve, reject) => {
        setTimeout(() => {
          if (outcome === 'refuse') { reject(new Error('refused')); return }
          try { resolve(callback(outcome === 'grant' ? { name } : null)) } catch (error) { reject(error) }
        }, 15)
      }),
      query: async () => ({ held: [], pending: [] })
    })

    it('holds the liveness from the call until the callback has run, so a thread whose only work is a free lock stays for it', async () => {
      const log = holdLiveness()
      const locks = platformLockManager(later('grant'))
      const done = locks.request('free', () => { log.push('callback'); return 'value' })
      expect(log).toEqual(['ref'])
      expect(await done).toBe('value')
      expect(log).toEqual(['ref', 'callback', 'unref'])
    })

    it('lets go once the callback has been called with null for an ifAvailable request, and when the platform refuses', async () => {
      const log = holdLiveness()
      expect(await platformLockManager(later('unavailable')).request('busy', { ifAvailable: true }, (lock: unknown) => lock)).toBeNull()
      expect(log).toEqual(['ref', 'unref'])
      log.length = 0
      await expect(platformLockManager(later('refuse')).request('refused', () => 'never')).rejects.toThrow('refused')
      expect(log).toEqual(['ref', 'unref'])
    })

    it('lets go when the callback throws, and takes nothing for a call it refuses itself', async () => {
      const log = holdLiveness()
      const locks = platformLockManager(later('grant'))
      await expect(locks.request('t', () => { throw new Error('boom') })).rejects.toThrow('boom')
      expect(log).toEqual(['ref', 'unref'])
      log.length = 0
      await expect((locks.request as (...args: unknown[]) => Promise<unknown>).call(locks, 't')).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
      await expect(locks.request('-t', () => 1)).rejects.toMatchObject({ name: 'NotSupportedError' })
      expect(log).toEqual([])
    })

    it('needs no liveness where the realm publishes none', async () => {
      expect(await platformLockManager(later('grant')).request('page', () => 'ok')).toBe('ok')
    })
  })

  it('releases a lock whose callback throws at once, and tells a manager built by hand from the platform\'s', async () => {
    const locks = fallbackLockManager()
    await expect(locks.request('t', () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(locks.request('t', () => 'free again')).resolves.toBe('free again')
    expect(() => new (locks.constructor as new () => unknown)()).toThrow(TypeError)
    expect(locks.request.length).toBe(2)
    expect(locks.query.length).toBe(0)
  })
})
