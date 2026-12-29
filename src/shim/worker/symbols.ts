// The registered symbols a child Worker's runtime publishes on its global
// scope for code bundled separately to find: registered (Symbol.for), so
// each bundle's copy of the shim reads the same one. A leaf module, so the
// page's worker_threads polyfill can name them without importing the
// runtime that sets them.

import type { NodeMessagePort } from './node-port.js'
import type { ThreadResourceLimits } from './protocol.js'

/** Where a nested worker_threads.Worker's ref()/unref() reach a forked child's own Liveness, so a ref'd thread keeps the fork alive (../child-process/thread.ts). */
export const FORK_LIVENESS_SYMBOL = Symbol.for('orivon.worker.fork-liveness')

/** Where the worker_threads polyfill reads isMainThread/threadId/parentPort/workerData/threadName/resourceLimits, set before the app module imports it (runtime-thread.ts). */
export const WORKER_THREADS_SYMBOL = Symbol.for('orivon.worker_threads')

/** Where a realm keeps its `worker_threads` environment data, a `Map` every bundle's copy of the polyfill reads (./environment-data.ts). */
export const ENVIRONMENT_DATA_SYMBOL = Symbol.for('orivon.worker_threads.environment-data')

/**
 * Where a Worker's `orivon` answers the calls on a file or folder picked in the page above it (orivon-client.ts), which
 * its own table of picks does not have. Read by `fs` (../fs/picked-elsewhere.ts) and by the server of a Worker's own.
 */
export const PICKS = Symbol.for('orivon.picks')
export type PickCalls = (id: string, member: string, args: readonly unknown[]) => Promise<unknown>

/** Where a Worker's `orivon` asks for a lock of the partition the site's child host runs in (far-locks.ts). */
export const FAR_LOCKS = Symbol.for('orivon.far-locks')

/**
 * What wraps a web port the runtime hands to a thread's code: the functions of the one copy of `worker/node-port.ts`
 * the thread's own `worker_threads` runs on. The runtime's bundle holds a copy of its own, and a port it wrapped would
 * not be the app's `MessagePort`.
 */
export interface ThreadPorts {
  readonly wrapPort: (port: MessagePort, onActive?: (active: boolean) => void) => NodeMessagePort
  readonly wrapPortsDeep: (value: unknown) => unknown
}

export interface WorkerThreadsGlobals {
  readonly threadId: number
  /** What the creator sent, its ports in Node's shape at any depth: wrapped on the first read, by `ports`. */
  readonly workerData: unknown
  /** The thread's end of its channel to the creator, wrapped on the first read, by `ports`. */
  readonly parentPort: NodeMessagePort
  readonly name: string
  readonly resourceLimits: ThreadResourceLimits
  /** Set by the first copy of the `worker_threads` polyfill that loads in the thread and does not defer (`deferPorts`), before it reads `parentPort` or `workerData`. */
  ports?: ThreadPorts | undefined
  /**
   * Set while the runtime imports the modules a run-time `require` answers, ahead of the module the thread runs: a copy
   * of the polyfill that loads then claims no `ports` and reads neither `parentPort` nor `workerData` until asked, so the
   * copy the thread's own code is bundled with, which loads next, is the one that wraps them.
   */
  deferPorts?: boolean | undefined
}
