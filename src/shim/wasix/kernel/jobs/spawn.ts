// What `posix_spawnattr` asks of a child before it runs: a group or a session of its own, and its signal mask.

import type { KernelThread, SpawnAttributes } from '../process.js'
import { threadSignals, UNBLOCKABLE } from '../signal-state.js'
import type { Call, Kernel, Process } from '../types.js'
import { jobOf, setpgid, setsid } from './groups.js'

const SETPGROUP = 2
const SETSIGMASK = 8
const SETSID = 128

export function takeSpawnAttributes (call: Call): SpawnAttributes | undefined {
  const thread = call.thread as KernelThread
  const { spawn } = thread
  thread.spawn = undefined
  return spawn
}

export function applySpawn (kernel: Kernel, child: Process, { flags, pgroup, mask }: SpawnAttributes): void {
  if ((flags & SETSID) !== 0) setsid(kernel, child)
  // A group that cannot be joined leaves the child where it is; the program hears nothing, since it has started.
  if ((flags & SETPGROUP) !== 0) {
    try { setpgid(kernel, child.parent!, child.pid, pgroup) } catch { /* as said above */ }
  }
  if ((flags & SETSIGMASK) !== 0) {
    jobOf(child).signals.blocked = mask
    for (const thread of child.threads.values()) threadSignals(thread).blocked = BigInt(mask >>> 0) & ~UNBLOCKABLE
  }
}
