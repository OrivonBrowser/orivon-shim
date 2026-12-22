// The registry behind `createHook`: the validation Node does, the order hooks are told in, a hook enabled or disabled
// while a callback runs, a hook that throws, and the page's timer functions: replaced only while a hook holds a
// callback (or an `AsyncLocalStorage` holds a store), put back after, and never over what another party installed since.
// Node's own `async_hooks` runs beside the shim where it can answer the same.

import nodeHooks from 'node:async_hooks'
import { inspect, promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { capturing } from '../../tests/support/uncaught-capture.js'
import { collectGarbage } from '../../tests/support/collect-garbage.js'
import shimHooks, { AsyncLocalStorage, AsyncResource, createHook, executionAsyncId, executionAsyncResource, triggerAsyncId } from '../async-hooks.js'
import { timersWrapped } from '../async-hooks-timers.js'

/** The error a call throws, or the value it answers, as comparable text. */
function outcome (run: () => unknown): string {
  try {
    const value = run()
    return `ok ${typeof value === 'object' && value !== null ? value.constructor.name : typeof value}`
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return `${name} ${code ?? '-'} ${message}`
  }
}

const live: Array<{ disable: () => unknown }> = []
const storages: AsyncLocalStorage<unknown>[] = []
afterEach(() => {
  for (const hook of live.splice(0)) hook.disable()
  for (const storage of storages.splice(0)) storage.disable()
})

/** The page's timer functions and `process.nextTick`, as a list a test can compare by identity. */
const functions = (): unknown[] => [
  globalThis.setTimeout, globalThis.setInterval, globalThis.setImmediate, globalThis.clearTimeout, globalThis.clearInterval,
  globalThis.clearImmediate, globalThis.queueMicrotask, globalThis.process.nextTick
]

describe('createHook validates as Node does', () => {
  const calls: Array<[string, (hooks: typeof nodeHooks) => unknown]> = [
    ['no argument', (hooks) => hooks.createHook(undefined as never)],
    ['null', (hooks) => hooks.createHook(null as never)],
    ['a number', (hooks) => hooks.createHook(1 as never)],
    ['an empty object', (hooks) => hooks.createHook({})],
    ['init that is a string', (hooks) => hooks.createHook({ init: 'x' as never })],
    ['before that is null', (hooks) => hooks.createHook({ before: null as never })],
    ['after that is a number', (hooks) => hooks.createHook({ after: 1 as never })],
    ['destroy that is an object', (hooks) => hooks.createHook({ destroy: {} as never })],
    ['promiseResolve that is true', (hooks) => hooks.createHook({ promiseResolve: true as never })],
    ['two bad callbacks: the first in Node\'s order is named', (hooks) => hooks.createHook({ promiseResolve: 1 as never, init: 1 as never })]
  ]
  it.each(calls)('%s', (_name, call) => {
    expect(outcome(() => call(shimHooks as unknown as typeof nodeHooks))).toBe(outcome(() => call(nodeHooks)))
  })

  it('answers an AsyncHook that prints, is built and chains as Node\'s does', () => {
    const init = (): void => {}
    const mine = createHook({ init })
    const theirs = nodeHooks.createHook({ init })
    expect(inspect(mine)).toBe(inspect(theirs))
    expect(mine.constructor.name).toBe('AsyncHook')
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(mine))).toEqual(Object.getOwnPropertyNames(Object.getPrototypeOf(theirs)))
    expect(createHook.length).toBe(nodeHooks.createHook.length)
    live.push(mine)
    expect([mine.enable(), mine.enable(), mine.disable(), mine.disable()]).toEqual([mine, mine, mine, mine])
  })
})

describe('the hooks an AsyncResource tells', () => {
  /** Runs `scenario` once for a module and answers what its hooks heard, as `name event` lines. */
  function listen (module: typeof nodeHooks, scenario: (module: typeof nodeHooks) => void): string[] {
    const heard: string[] = []
    const first = module.createHook({
      init (this: unknown, id, type) { heard.push(`first init ${type} ${this === first}`) },
      before () { heard.push('first before') }
    })
    const second = module.createHook({ init (_id, type) { heard.push(`second init ${type}`) }, after () { heard.push('second after') } })
    second.enable()
    first.enable()
    try {
      scenario(module)
    } finally {
      first.disable()
      second.disable()
    }
    return heard
  }

  it('tells the hooks in the order they were enabled, with the hook as this', () => {
    const scenario = (module: typeof nodeHooks): void => { new module.AsyncResource('probe').runInAsyncScope(() => {}) }
    expect(listen(shimHooks as unknown as typeof nodeHooks, scenario)).toEqual(listen(nodeHooks, scenario))
    expect(listen(shimHooks as unknown as typeof nodeHooks, scenario)).toEqual(['second init probe', 'first init probe true', 'first before', 'second after'])
  })

  it('enable() inside a callback takes effect from the next event, as Node does', () => {
    const scenario = (module: typeof nodeHooks): string[] => {
      const heard: string[] = []
      const late = module.createHook({ init (_id, type) { heard.push(`late ${type}`) } })
      const enabler = module.createHook({ init (_id, type) { heard.push(`enabler ${type}`); late.enable() } }).enable()
      try {
        new module.AsyncResource('one')
        new module.AsyncResource('two')
      } finally {
        enabler.disable()
        late.disable()
      }
      return heard
    }
    const mine = scenario(shimHooks as unknown as typeof nodeHooks)
    expect(mine).toEqual(scenario(nodeHooks))
    expect(mine).toEqual(['enabler one', 'enabler two', 'late two'])
  })

  it('disable() inside init stops the hook for the next resource', () => {
    const scenario = (module: typeof nodeHooks): string[] => {
      const heard: string[] = []
      const hook = module.createHook({ init (_id, type) { heard.push(type); hook.disable() } }).enable()
      try {
        new module.AsyncResource('one')
        new module.AsyncResource('two')
      } finally {
        hook.disable()
      }
      return heard
    }
    expect(scenario(shimHooks as unknown as typeof nodeHooks)).toEqual(scenario(nodeHooks))
    expect(scenario(shimHooks as unknown as typeof nodeHooks)).toEqual(['one'])
  })

  it('throws ERR_ASYNC_TYPE for an empty type only while an enabled hook holds init, with Node\'s message', () => {
    const asked = (module: typeof nodeHooks): string[] => {
      const lines = [outcome(() => new module.AsyncResource(''))]
      const hook = module.createHook({ init () {} }).enable()
      lines.push(outcome(() => new module.AsyncResource('')))
      hook.disable()
      const destroyOnly = module.createHook({ destroy () {} }).enable()
      lines.push(outcome(() => new module.AsyncResource('')))
      destroyOnly.disable()
      return lines
    }
    expect(asked(shimHooks as unknown as typeof nodeHooks)).toEqual(asked(nodeHooks))
    expect(asked(shimHooks as unknown as typeof nodeHooks)[1]).toBe('TypeError ERR_ASYNC_TYPE Invalid name for async "type": ')
  })

  it('validates the type and the trigger id as Node does', () => {
    const attempts: Array<(module: typeof nodeHooks) => unknown> = [
      (module) => new (module.AsyncResource as unknown as new (type?: unknown) => unknown)(),
      (module) => new (module.AsyncResource as unknown as new (type?: unknown) => unknown)(1),
      (module) => new module.AsyncResource('x', -2),
      (module) => new module.AsyncResource('x', 1.5),
      (module) => new module.AsyncResource('x', { triggerAsyncId: Number.NaN }),
      (module) => new module.AsyncResource('x', { triggerAsyncId: '3' as never }),
      (module) => new module.AsyncResource('x', null as never),
      (module) => new module.AsyncResource('x', -1).triggerAsyncId(),
      (module) => new module.AsyncResource('x', { triggerAsyncId: 7 }).triggerAsyncId(),
      (module) => new module.AsyncResource('x').bind(undefined as never),
      (module) => new module.AsyncResource('x').bind(1 as never),
      (module) => module.AsyncResource.bind(1 as never)
    ]
    for (const attempt of attempts) {
      expect(outcome(() => attempt(shimHooks as unknown as typeof nodeHooks))).toBe(outcome(() => attempt(nodeHooks)))
    }
  })

  it('reports a hook that throws as an uncaught error in a later tick, and the other hooks and the operation go on', async () => {
    const heard: string[] = []
    const bad = createHook({ init (_id, type) { if (type === 'probe') throw new Error('hook threw') } }).enable()
    const good = createHook({ init (_id, type) { if (type === 'probe') heard.push(type) } }).enable()
    live.push(bad, good)
    let made: AsyncResource | undefined
    const capture = await capturing(() => { made = new AsyncResource('probe') })
    expect(made).toBeInstanceOf(AsyncResource)
    expect(heard).toEqual(['probe'])
    expect((capture.uncaught as Error[]).map((error) => error.message)).toEqual(['hook threw'])
  })
})

describe('a resource nothing holds any more', () => {
  /** Makes three resources that are let go: one to collect, one that asks to be destroyed by hand, one destroyed by hand. Answers what the hook heard of them. */
  async function collected (module: typeof nodeHooks): Promise<string[]> {
    const ids = new Map<number, string>()
    const heard: string[] = []
    const hook = module.createHook({
      init (id, type) { if (type.startsWith('probe')) ids.set(id, type) },
      destroy (id) { const type = ids.get(id); if (type !== undefined) heard.push(`destroy ${type}`) }
    }).enable()
    const make = (): void => {
      new module.AsyncResource('probe-collected')
      new module.AsyncResource('probe-manual', { requireManualDestroy: true })
      new module.AsyncResource('probe-ended').emitDestroy()
    }
    make()
    await collectGarbage()
    await collectGarbage()
    hook.disable()
    return heard.sort()
  }

  it('is destroyed when it is collected, unless it asked for a manual destroy, and never twice', async () => {
    const mine = await collected(shimHooks as unknown as typeof nodeHooks)
    expect(mine).toEqual(await collected(nodeHooks))
    expect(mine).toEqual(['destroy probe-collected', 'destroy probe-ended'])
  })
})

describe('the ids and the resource of the code that runs', () => {
  /** Inside a callback of each timer function: what the code reads of its own resource, and what the hook said at `init`. */
  async function inside (module: typeof nodeHooks): Promise<string[]> {
    const lines: string[] = []
    const created = new Map<number, { type: string, trigger: number }>()
    const hook = module.createHook({ init (id, type, trigger) { created.set(id, { type, trigger }) } }).enable()
    const owner = new module.AsyncResource('probe-owner')
    // Each of the five callbacks adds its line, and the one that adds the last resolves: nothing waits for a fixed time.
    let finish!: () => void
    const done = new Promise<void>((resolve) => { finish = resolve })
    const add = (line: string): void => { lines.push(line); if (lines.length === 5) finish() }
    const check = (label: string, resource: object): void => {
      const own = module.executionAsyncId()
      const made = created.get(own)
      add(`${label} type=${made?.type} trigger=${made?.trigger === owner.asyncId() ? 'owner' : 'other'} sameTrigger=${module.triggerAsyncId() === made?.trigger} resource=${module.executionAsyncResource() === resource}`)
    }
    owner.runInAsyncScope(() => {
      const timeout = setTimeout(() => { check('timeout', timeout) }, 1)
      const interval = setInterval(() => { check('interval', interval); clearInterval(interval) }, 1)
      const immediate = setImmediate(() => { check('immediate', immediate) })
      process.nextTick(() => { add(`tick type=${created.get(module.executionAsyncId())?.type}`) })
      queueMicrotask(() => { add(`microtask type=${created.get(module.executionAsyncId())?.type} resource=${module.executionAsyncResource().constructor.name}`) })
    })
    await done
    hook.disable()
    return lines.sort()
  }

  it('answer the timer, the immediate, the tick or the microtask inside a callback, and the id of the code that scheduled it', async () => {
    const mine = await inside(shimHooks as unknown as typeof nodeHooks)
    expect(mine).toEqual(await inside(nodeHooks))
    expect(mine).toEqual([
      'immediate type=Immediate trigger=owner sameTrigger=true resource=true',
      'interval type=Timeout trigger=owner sameTrigger=true resource=true',
      'microtask type=Microtask resource=AsyncResource',
      'tick type=TickObject',
      'timeout type=Timeout trigger=owner sameTrigger=true resource=true'
    ])
  })

  it('stay the entry script\'s inside a callback while nothing is wrapped: a timer is not a resource until a hook or a storage asks', async () => {
    expect(timersWrapped()).toBe(false)
    const seen = await new Promise<number[]>((resolve) => {
      setTimeout(() => { resolve([executionAsyncId(), triggerAsyncId()]) }, 1)
    })
    expect(seen).toEqual([1, 0])
    expect(executionAsyncResource()).toBe(executionAsyncResource())
  })
})

describe('the page\'s timer functions', () => {
  const nodes = functions()

  it('are replaced only while a hook holds a callback, and put back by the last disable', () => {
    expect(functions()).toEqual(nodes)
    const empty = createHook({}).enable()
    live.push(empty)
    expect(functions()).toEqual(nodes)
    const first = createHook({ init () {} }).enable()
    const second = createHook({ destroy () {} }).enable()
    live.push(first, second)
    const wrapped = functions()
    wrapped.forEach((fn, at) => { expect(fn).not.toBe(nodes[at]) })
    first.disable()
    expect(functions()).toEqual(wrapped)
    second.disable()
    expect(functions()).toEqual(nodes)
  })

  it('look like what they wrap: the name, the length and the properties an app reads', () => {
    const hook = createHook({ init () {} }).enable()
    live.push(hook)
    const mine = functions() as Array<(...args: never[]) => unknown>
    const theirs = nodes as Array<(...args: never[]) => unknown>
    expect(mine.map((fn) => [fn.name, fn.length])).toEqual(theirs.map((fn) => [fn.name, fn.length]))
    expect(typeof (globalThis.setTimeout as unknown as Record<symbol, unknown>)[promisify.custom]).toBe('function')
  })

  it('never overwrite what another party installed since: the wrapper left underneath passes calls through', async () => {
    const hook = createHook({ init () { throw new Error('a disabled hook is never told') } }).enable()
    live.push(hook)
    const mine = globalThis.setTimeout
    const theirs = function (this: unknown, ...args: Parameters<typeof setTimeout>): ReturnType<typeof setTimeout> { return Reflect.apply(mine, this, args) } as typeof setTimeout
    globalThis.setTimeout = theirs
    try {
      hook.disable()
      expect(globalThis.setTimeout).toBe(theirs)
      expect(globalThis.setInterval).toBe(nodes[1])
      expect(globalThis.queueMicrotask).toBe(nodes[6])
      const capture = await capturing(async () => { await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 1)) })
      expect(capture.uncaught).toEqual([])
      // Enabled again, it wraps what is there now and the whole chain ends at Node's own function.
      const heard: string[] = []
      const again = createHook({ init (_id, type) { heard.push(type) } }).enable()
      live.push(again)
      await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 1))
      expect(heard).toContain('Timeout')
      again.disable()
      expect(globalThis.setTimeout).toBe(theirs)
    } finally {
      globalThis.setTimeout = nodes[0] as typeof setTimeout
    }
  })

  it('stay as they were when nothing uses async_hooks: importing the module, making hooks, resources and storages replaces nothing', async () => {
    vi.resetModules()
    const before = functions()
    const fresh = await import('../async-hooks.js')
    createHook({ init () {} })
    new fresh.AsyncResource('probe').runInAsyncScope(() => {})
    const storage = new fresh.AsyncLocalStorage<number>()
    storage.getStore()
    storage.exit(() => {})
    storage.disable()
    fresh.createHook({ init () {} }).disable()
    fresh.createHook({}).enable().disable()
    expect(functions()).toEqual(before)
    // The first stored value is what wraps them, and disable() what lets them go.
    storages.push(storage)
    storage.run(1, () => { expect(functions()).not.toEqual(before) })
    expect(functions()).not.toEqual(before)
    storage.disable()
    expect(functions()).toEqual(before)
  })
})
