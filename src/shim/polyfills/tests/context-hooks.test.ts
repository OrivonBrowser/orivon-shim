// What a hook, `v8.promiseHooks` and a domain hear of promises and of code after an await, beside Node 24.11.1. No
// build reads these tests, so an async function of the shim's half is written the way the transform writes it, over
// `$oc$` (async-context/carrier.ts).

import nodeHooks from 'node:async_hooks'
import nodeV8 from 'node:v8'
import { describe, expect, it } from 'vitest'
import { carrier } from '../../async-context/carrier.js'
import { promiseHooks as shimPromiseHooks } from '../../v8/promise-hooks.js'
import shimHooks from '../async-hooks.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { inNode, withPage } from './domain-support.js'

type Api = typeof nodeHooks
const node = nodeHooks
const shim = shimHooks as unknown as Api

const turn = async (): Promise<void> => { await new Promise<void>((resolve) => { setTimeout(resolve, 5) }) }

/** What a hook is told of the promises `scenario` hands back, each by the name the scenario gave it. */
async function told (api: Api, scenario: () => Record<string, Promise<unknown>>): Promise<string[]> {
  await turn()
  const events: Array<[string, number, number, object | undefined]> = []
  const hook = api.createHook({
    init (id, type, trigger, resource) { if (type === 'PROMISE') events.push(['init', id, trigger, resource]) },
    before (id) { events.push(['before', id, 0, undefined]) },
    after (id) { events.push(['after', id, 0, undefined]) },
    promiseResolve (id) { events.push(['resolve', id, 0, undefined]) }
  }).enable()
  let made: Record<string, Promise<unknown>>
  try {
    made = scenario()
    await turn()
  } finally {
    hook.disable()
  }
  const names = new Map<number, string>()
  for (const [kind, id, , resource] of events) {
    const name = Object.keys(made).find((key) => made[key] === resource)
    if (kind === 'init' && name !== undefined) names.set(id, name)
  }
  return events.filter(([, id]) => names.has(id)).map(([kind, id, trigger]) => kind === 'init' ? `init ${names.get(id)} from ${names.get(trigger) ?? 'outer'}` : `${kind} ${names.get(id)}`)
}

const SCENARIOS: Record<string, () => Record<string, Promise<unknown>>> = {
  'then on a resolved promise': () => { const p = Promise.resolve(1); return { p, q: p.then(() => 2) } },
  'catch of a rejection': () => { const p = Promise.reject(new Error('no')); return { p, q: p.catch(() => 2) } },
  'a then with no handler for how it settled': () => { const p = Promise.reject(new Error('no')); const q = p.then(() => 1); return { p, q, r: q.catch(() => 2) } },
  'a chain': () => { const p = Promise.resolve(1); const q = p.then((v) => v); return { p, q, r: q.then(() => 3) } }
}

describe('createHook over promises', () => {
  it.each(Object.keys(SCENARIOS))('tells what Node tells of %s', async (name) => {
    const scenario = SCENARIOS[name]!
    const expected = await told(node, scenario)
    expect(expected.length).toBeGreaterThan(3)
    expect(await told(shim, scenario)).toEqual(expected)
  })

  it('tells destroy of a promise once the engine collects it', async () => {
    const v8 = await import('node:v8')
    const vm = await import('node:vm')
    v8.setFlagsFromString('--expose-gc')
    const gc = vm.runInNewContext('gc') as () => void
    const born = new Set<number>()
    const gone = new Set<number>()
    const hook = shim.createHook({ init (id, type) { if (type === 'PROMISE') born.add(id) }, destroy (id) { gone.add(id) } }).enable()
    try {
      void Promise.resolve(1).then(() => 2)
      for (let tries = 0; tries < 50 && ![...born].every((id) => gone.has(id)); tries++) {
        gc()
        await turn()
      }
      expect(born.size).toBeGreaterThan(1)
      expect([...born].filter((id) => !gone.has(id))).toEqual([])
    } finally {
      hook.disable()
    }
  })

  it('tells init, resolve, before and after of an async function, its await and a new Promise, each matched', async () => {
    const events: Array<[string, number]> = []
    const types = new Map<number, string>()
    const hook = shim.createHook({
      init (id, type, _trigger, resource) { if (type === 'PROMISE') { types.set(id, type); expect(resource).toBeInstanceOf(Promise); events.push(['init', id]) } },
      before (id) { if (types.has(id)) events.push(['before', id]) },
      after (id) { if (types.has(id)) events.push(['after', id]) },
      promiseResolve (id) { if (types.has(id)) events.push(['resolve', id]) },
      destroy (id) { if (types.has(id)) events.push(['destroy', id]) }
    }).enable()
    const seen: number[] = []
    try {
      // async () => { seen.push(id()); await new Promise((r) => r()); seen.push(id()) }
      await (async () => {
        const $os$ = carrier.n()
        try {
          seen.push(shim.executionAsyncId())
          carrier.r(await carrier.a(new Promise(carrier.x((r: () => void) => { r() }, Promise) as never), $os$), $os$)
          seen.push(shim.executionAsyncId())
        } catch (error) { throw carrier.k(error, $os$) } finally { carrier.e($os$) }
      })()
      await turn()
    } finally {
      hook.disable()
    }
    expect(seen[1]).not.toBe(seen[0])
    const of = (id: number): string[] => events.filter(([, at]) => at === id).map(([kind]) => kind)
    // The function's own promise and the one `new Promise` made never run as a callback; the await does.
    const lives = [...types.keys()].map(of).filter((kinds) => kinds[0] === 'init')
    expect(lives).toContainEqual(['init', 'resolve', 'destroy'])
    expect(of(seen[1]!)).toEqual(['init', 'resolve', 'before', 'after', 'destroy'])
    expect(carrier.current().asyncId).toBe(seen[0])
  })
})

type PromiseHooks = typeof nodeV8.promiseHooks

/** What the promise hooks are told of the promises `scenario` hands back. */
async function promised (hooks: PromiseHooks, scenario: () => Record<string, Promise<unknown>>): Promise<string[]> {
  await turn()
  const events: Array<[string, unknown, unknown]> = []
  const stop = hooks.createHook({
    init (promise, parent) { events.push(['init', promise, parent]) },
    before (promise) { events.push(['before', promise, undefined]) },
    after (promise) { events.push(['after', promise, undefined]) },
    settled (promise) { events.push(['settled', promise, undefined]) }
  }) as () => void
  let made: Record<string, Promise<unknown>>
  try {
    made = scenario()
    await turn()
  } finally {
    stop()
  }
  const name = (value: unknown): string | undefined => Object.keys(made).find((key) => made[key] === value)
  return events.flatMap(([kind, promise, parent]) => name(promise) === undefined ? [] : [kind === 'init' ? `init ${name(promise)} parent ${name(parent) ?? String(parent === undefined)}` : `${kind} ${name(promise)}`])
}

describe('v8.promiseHooks', () => {
  const shimHook = shimPromiseHooks as unknown as PromiseHooks

  it.each(Object.keys(SCENARIOS))('tells what Node tells of %s', async (name) => {
    const scenario = SCENARIOS[name]!
    expect(await promised(shimHook, scenario)).toEqual(await promised(nodeV8.promiseHooks, scenario))
  })

  it.each(['onInit', 'onBefore', 'onAfter', 'onSettled'] as const)('%s hears one kind until its stop function is called', async (member) => {
    const count = async (hooks: PromiseHooks): Promise<number[]> => {
      await turn()
      const made: unknown[] = []
      const counts: number[] = []
      let seen = 0
      const stop = hooks[member]((promise: Promise<unknown>) => { if (made.includes(promise)) seen++ }) as () => void
      const run = async (): Promise<void> => {
        const p = Promise.resolve(1)
        made.push(p)
        made.push(p.then(() => {}))
        await turn()
      }
      await run()
      counts.push(seen)
      stop()
      await run()
      counts.push(seen)
      return counts
    }
    const expected = await count(nodeV8.promiseHooks)
    // `onInit` hears a promise before the caller holds it, so the count is taken of the second run's lookup alone.
    expect(await count(shimHook)).toEqual(expected)
  })

  it('refuses what Node refuses, with its code and message', () => {
    const refusal = (call: () => unknown): unknown => { try { (call() as () => void)() } catch (error) { return { code: (error as { code: string }).code, message: (error as Error).message } } return 'took it' }
    for (const bad of [undefined, 5, async () => {}]) {
      for (const member of ['onInit', 'onBefore', 'onAfter', 'onSettled'] as const) {
        expect(refusal(() => shimHook[member](bad as never))).toEqual(refusal(() => nodeV8.promiseHooks[member](bad as never)))
      }
    }
    for (const key of ['init', 'before', 'after', 'settled']) {
      expect(refusal(() => shimHook.createHook({ [key]: 5 }))).toEqual(refusal(() => nodeV8.promiseHooks.createHook({ [key]: 5 })))
    }
    expect(Object.keys(shimHook)).toEqual(Object.keys(nodeV8.promiseHooks))
  })
})

describe('a rejection nobody handled, in the page', () => {
  it('is heard in the context the promise failed in', async () => {
    const { AsyncLocalStorage } = shim
    const storage = new AsyncLocalStorage<string>()
    const reason = new Error('lost')
    const failed = storage.run('request 7', () => Promise.reject(reason))
    failed.catch(() => {})
    expect(carrier.inFailureFrame(reason, () => storage.getStore())).toBe('request 7')
    expect(carrier.inFailureFrame(new Error('never seen'), () => storage.getStore())).toBeUndefined()
    storage.disable()
  })
})

const PREAMBLE = "const d = domain.create(); d.on('error', (e) => log('D took', e.message, process.domain === d)); "

describe('domain and the code that runs later', () => {
  it.each([
    ['a timer callback that throws', "d.run(() => setTimeout(() => { throw new Error('t') }, 1))"],
    ['a timer set inside a then', "d.run(() => Promise.resolve().then(() => setTimeout(() => { throw new Error('n') }, 1)))"],
    ['process.domain in a then', "d.run(() => Promise.resolve().then(() => log('then sees', process.domain === d))); log('after', process.domain)"]
  ])('takes %s as Node does', async (_name, body) => {
    const code = PREAMBLE + body
    const expected = inNode(code)
    const { inShim } = await import('./domain-support.js')
    expect(await inShim(code)).toEqual(expected)
  }, 60_000)

  it('takes a rejection made inside run, and a throw after an await, as Node does', async () => {
    const expected = inNode(PREAMBLE + `
      d.run(() => { Promise.reject(new Error('r')) })
      setTimeout(() => d.run(async () => { await null; throw new Error('after await') }), 20)`)
    const listeners = new Map<string, (event: object) => void>()
    const log: unknown[][] = []
    const natural = Promise.prototype.catch
    await withPage(async (page) => {
      const domain = (await import('../domain.js')).default
      const { carrier: fresh } = await import('../../async-context/carrier.js')
      const d = domain.create()
      d.on('error', (e: Error) => log.push(['D took', e.message, page.process.domain === d]))
      const hear = (promise: Promise<unknown>, reason: Error): void => {
        natural.call(promise, () => {})
        listeners.get('unhandledrejection')?.({ reason, promise, preventDefault: () => {} })
      }
      const first = new Error('r')
      let rejected!: Promise<unknown>
      d.run(() => { rejected = Promise.reject(first) })
      hear(rejected, first)
      const second = new Error('after await')
      let later!: Promise<unknown>
      d.run(() => {
        later = (async () => {
          const $os$ = fresh.n()
          try {
            fresh.r(await fresh.a(null, $os$), $os$)
            throw second
          } catch (error) { throw fresh.k(error, $os$) } finally { fresh.e($os$) }
        })()
      })
      natural.call(later, () => {})
      await turn()
      hear(later, second)
    }, 10, { addEventListener: (type: string, listener: (event: object) => void) => listeners.set(type, listener), removeEventListener: (type: string) => listeners.delete(type) })
    expect(log.map((line) => line.join(' '))).toEqual(expected.log)
  }, 60_000)
})

describe('domain and the shim\'s own callbacks', () => {
  it('is the domain inside an fs callback made under it, as in Node', async () => {
    const disk = await createRealDiskFs()
    const global = globalThis as { orivon?: unknown }
    global.orivon = disk.orivon
    try {
      const seen: boolean[] = []
      await withPage(async (page) => {
        const domain = (await import('../domain.js')).default
        const fs = await import('../../fs/fs.js')
        const d = domain.create()
        await new Promise<void>((resolve) => {
          d.run(() => {
            fs.stat('nothing here', () => {
              seen.push(page.process.domain === d)
              resolve()
            })
          })
        })
      })
      expect(seen).toEqual([true])
    } finally {
      delete global.orivon
    }
  }, 60_000)
})
