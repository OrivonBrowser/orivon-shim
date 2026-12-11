// `createHook` returns a hook that can be enabled and disabled and that never fires: no resource is reported to `init`,
// `before`, `after`, `destroy` or `promiseResolve`, whatever the program does. Node's calls `init` for an
// `AsyncResource` and for a timer, which is what a tracing library listens for.

import nodeHooks from 'node:async_hooks'
import { afterEach, describe, expect, it } from 'vitest'
import { AsyncResource, createHook } from '../async-hooks.js'

/** What a hook was told, by callback name. */
function recorder (): { events: string[], hooks: Record<'init' | 'before' | 'after' | 'destroy' | 'promiseResolve', (...args: unknown[]) => void> } {
  const events: string[] = []
  const note = (name: string) => (...args: unknown[]): void => { events.push(name === 'init' ? `init ${String(args[1])}` : name) }
  return { events, hooks: { init: note('init'), before: note('before'), after: note('after'), destroy: note('destroy'), promiseResolve: note('promiseResolve') } }
}

/** Runs what a tracing library would see: a resource's life, a promise, a timer. */
async function activity (Resource: typeof AsyncResource | typeof nodeHooks.AsyncResource): Promise<void> {
  const resource = new Resource('probe') as nodeHooks.AsyncResource
  resource.runInAsyncScope(() => {})
  resource.emitDestroy()
  await Promise.resolve().then(() => {})
  await new Promise<void>((resolve) => setTimeout(resolve, 1))
}

const live: Array<{ disable: () => unknown }> = []
afterEach(() => { for (const hook of live.splice(0)) hook.disable() })

describe('async_hooks.createHook', () => {
  it('never calls a callback of an enabled hook, whatever runs', async () => {
    const { events, hooks } = recorder()
    const hook = createHook(hooks).enable()
    live.push(hook)
    await activity(AsyncResource)
    expect(events).toEqual([])
  })

  it('reports the same silence after disable and enable again', async () => {
    const { events, hooks } = recorder()
    const hook = createHook(hooks)
    live.push(hook)
    hook.enable().disable().enable()
    await activity(AsyncResource)
    expect(events).toEqual([])
  })

  it('fires in Node, which is the difference', async () => {
    const { events, hooks } = recorder()
    const hook = nodeHooks.createHook(hooks).enable()
    live.push(hook)
    await activity(nodeHooks.AsyncResource)
    hook.disable()
    expect(events).toContain('init probe')
    expect(events).toContain('destroy')
  })
})
