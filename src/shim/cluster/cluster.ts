// Picks the role, as Node's `lib/cluster.js` does: a process with NODE_UNIQUE_ID in its env is a worker, any other the
// primary. The page is always the primary; a forked worker is told what it is by the env `cluster.fork` gave it.

import { createChild, type ChildCluster, type ChildProcessLike } from './child.js'
import { createPrimary, type PrimaryCluster, type PrimaryProcess } from './primary.js'

export type Cluster = PrimaryCluster | ChildCluster

export function createCluster (proc: PrimaryProcess & ChildProcessLike): Cluster {
  return Object.prototype.hasOwnProperty.call(proc.env, 'NODE_UNIQUE_ID') ? createChild(proc) : createPrimary(proc)
}
