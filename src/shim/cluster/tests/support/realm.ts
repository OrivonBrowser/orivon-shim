// Test harness: a primary and its workers in one test process, each worker with the module graph of a Worker of its own
// (a fresh import), so the worker's `net/cluster-hook.ts` is not the primary's. Workers are the in-process Worker
// stand-in of child-process/tests/support, and a worker's module runs the function registered for its URL.

import { vi } from 'vitest'
import type { Orivon } from '../../../../contracts/capability-api.js'
import { forkModules } from '../../../child-process/tests/support/in-process-worker.js'
import { listenViaRealSocket } from '../../../tests/support/real-tcp-listen.js'
import type { ForkScope } from '../../../worker/runtime-fork.js'
import type { PrimaryProcess } from '../../primary.js'

export const ORIGIN = 'https://app.test'

/** What a worker's module gets: the realm's own cluster and net, and the Worker scope it runs in. */
export interface WorkerRealm {
  readonly scope: ForkScope
  readonly cluster: typeof import('../../cluster.js')
  readonly net: typeof import('../../../net/net.js')
}

const intervals: Array<ReturnType<typeof setInterval>> = []
let turn: Promise<unknown> = Promise.resolve()

/** Stubs what a primary and its forks need of a page, and ends what a worker's server left running. */
export function installPage (): { dispose (): void } {
  vi.stubGlobal('location', { origin: ORIGIN })
  const listen = listenViaRealSocket()
  vi.stubGlobal('orivon', { net: { listen: async (options: { port: number, scope: 'local' | 'network' }) => await listen(options) } } as unknown as Orivon)
  const real = globalThis.setInterval
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((...args: Parameters<typeof setInterval>) => {
    const handle = real(...args)
    intervals.push(handle)
    return handle
  }) as typeof setInterval)
  return {
    dispose: () => {
      for (const handle of intervals.splice(0)) clearInterval(handle)
      forkModules.clear()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  }
}

/** What the primary reads of its process, for a test: the page's `process.argv[1]` is the entry a default fork starts. */
export function primaryProcess (argv: string[], env: Record<string, string | undefined> = { HOME: '/orivon/app' }): PrimaryProcess {
  return { env, argv, execArgv: [], platform: 'linux', nextTick: process.nextTick.bind(process) }
}

/**
 * Registers `run` as the module a fork of `path` starts, in a realm of its own. Two workers never import at once: a reset
 * of the module registry between a worker's first and last import would give it two copies of a module.
 */
export function workerModule (path: string, run: (realm: WorkerRealm) => void | Promise<void>): void {
  forkModules.set(`${ORIGIN}${path}`, async (scope) => {
    const ready = turn.then(async () => {
      vi.resetModules()
      const [cluster, net] = await Promise.all([import('../../cluster.js'), import('../../../net/net.js')])
      return { scope, cluster, net }
    })
    turn = ready.catch(() => {})
    await run(await ready)
  })
}

export const until = async (done: () => boolean, ms = 4000): Promise<void> => {
  const start = Date.now()
  while (!done()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
