// `cluster` module target (module-map.ts). `require('cluster')` is the cluster object itself, an EventEmitter, as
// Node's is. The role is read from the env as the module loads; evaluating it in the page only builds the emitter and
// its fields. A worker's evaluation is the worker's start (child.ts).

import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { createCluster } from './cluster.js'
import type { ChildCluster } from './child.js'
import type { PrimaryCluster } from './primary.js'

const cluster = createCluster(globalThis.process as unknown as Parameters<typeof createCluster>[0]) as PrimaryCluster & ChildCluster
if (cluster.isWorker) cluster._setupWorker()
registerBuiltin('cluster', cluster)

export const { isPrimary, isMaster, isWorker, SCHED_NONE, SCHED_RR, schedulingPolicy, Worker, workers, settings, fork, setupPrimary, setupMaster, disconnect, _events, _eventsCount, _maxListeners } = cluster as unknown as PrimaryCluster & { _events: unknown, _eventsCount: number, _maxListeners: unknown }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/cluster.js'

export default cluster
