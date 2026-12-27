// What the two ways a copy of a file is followed (copies.ts, followed.ts) share: whose memory it is in, and how much is
// held to compare copies with.

import { LIMITS } from '../limits.js'
import type { Kernel, Process } from '../types.js'
import type { Copy } from './copy.js'

const kept = new WeakMap<Kernel, number>()

/** Room to keep what a file held, or undefined where the family holds all it may. */
export function takeSeen (kernel: Kernel, length: number): Uint8Array | undefined {
  const bytes = (kept.get(kernel) ?? 0) + length
  if (bytes > LIMITS.sharedMemoryBytes) return undefined
  // Counted once it is there: a memory that cannot be had is not given back either.
  const seen = new Uint8Array(length)
  kept.set(kernel, bytes)
  return seen
}

export function giveSeen (kernel: Kernel, copy: Copy): void {
  if (copy.seen !== undefined) kept.set(kernel, (kept.get(kernel) ?? 0) - copy.seen.length)
}

/** The process whose memory `process` runs in: its parent's, for a vfork child until it starts a program. */
export function ownerOf (process: Process): Process {
  let owner = process
  while (owner.parent !== undefined && owner.parent.rawMemory === owner.rawMemory) owner = owner.parent
  return owner
}
