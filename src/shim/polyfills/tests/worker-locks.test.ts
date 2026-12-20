// `worker_threads.locks`: the platform's `navigator.locks` where there is one, else a small manager of the realm that
// answers as Node 24.11.1's own does. Each scenario runs against Node's `navigator.locks` and against the fallback and the
// two logs must be equal: ordering of shared and exclusive requests, `ifAvailable`, `steal`, `signal`, the `query()`
// shape, the callback's arguments and every argument error (their names, codes and messages).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { fallbackLockManager, lockManager } from '../worker-locks.js'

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
    const holder = locks.request(n('st'), async () => { await tick(30); order.push('holder done') }).catch((error: unknown) => { lost = described(error); order.push('holder rejected') })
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
})

describe('worker_threads.locks', () => {
  it('is the platform\'s navigator.locks where the page has one', () => {
    expect(lockManager()).toBe((globalThis.navigator as unknown as { locks: unknown }).locks)
  })

  it('is one manager of the realm, the same for every caller, where the page has none', () => {
    vi.stubGlobal('navigator', {})
    expect(lockManager()).toBe(lockManager())
    expect(Object.prototype.toString.call(lockManager())).toBe('[object LockManager]')
  })

  it('answers every scenario as Node\'s own LockManager does', async () => {
    const node = await run(asManager((globalThis.navigator as unknown as { locks: unknown }).locks), 'node')
    const fallback = await run(asManager(fallbackLockManager()), 'fallback')
    for (const label of Object.keys(scenarios)) expect(fallback[label], label).toEqual(node[label])
  }, 20_000)

  it('releases a lock whose callback throws at once, and tells a manager built by hand from the platform\'s', async () => {
    const locks = fallbackLockManager()
    await expect(locks.request('t', () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(locks.request('t', () => 'free again')).resolves.toBe('free again')
    expect(() => new (locks.constructor as new () => unknown)()).toThrow(TypeError)
    expect(locks.request.length).toBe(2)
    expect(locks.query.length).toBe(0)
  })
})
