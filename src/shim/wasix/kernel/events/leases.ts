// File leases (`F_SETLEASE`): granted and refused as Linux does for the file's owner, and the holder is signalled when
// another open breaks one. The opener is not held back until the lease is given up.

import { onReleased } from '../descriptors.js'
import { E, refuse } from '../errno.js'
import type { Kernel, OpenFile } from '../types.js'
import { vfsFor } from '../vfs/index.js'
import { Positioned } from '../vfs/positioned.js'
import { asyncOf, OWNER, POLL, signalOwner } from './sigio.js'

export const LEASE = { READ: 0, WRITE: 1, NONE: 2 } as const

interface Lease { type: number, readonly path: string }

const leases = new WeakMap<Kernel, Map<OpenFile, Lease>>()

function leasesOf (kernel: Kernel): Map<OpenFile, Lease> {
  let all = leases.get(kernel)
  if (all === undefined) {
    const made = new Map<OpenFile, Lease>()
    all = made
    leases.set(kernel, made)
    vfsFor(kernel).events.onOpen = (file, path, written) => {
      for (const [holder, lease] of made) {
        if (holder === file || lease.path !== path || (lease.type === LEASE.READ && !written)) continue
        // What is left to the holder: a read lease where the newcomer only reads, none where it writes.
        lease.type = written ? LEASE.NONE : LEASE.READ
        signalOwner(kernel, holder, undefined, POLL.MSG)
      }
    }
  }
  return all
}

export function leaseOf (kernel: Kernel, file: OpenFile): number {
  return leases.get(kernel)?.get(file)?.type ?? LEASE.NONE
}

export function setLease (kernel: Kernel, file: OpenFile, type: number, pid: number, fd: number): void {
  if (type !== LEASE.READ && type !== LEASE.WRITE && type !== LEASE.NONE) refuse(E.INVAL)
  const { events } = vfsFor(kernel)
  const path = events.pathOf(file)
  if (file.kind !== 'file' || !(file instanceof Positioned) || path === undefined) refuse(E.INVAL)
  const all = leasesOf(kernel)
  if (type === LEASE.NONE) {
    if (!all.delete(file)) refuse(E.AGAIN)
    return
  }
  const others = events.openOn(file)
  if (type === LEASE.READ && ((file as Positioned).writable || others.some((other) => other.written))) refuse(E.AGAIN)
  if (type === LEASE.WRITE && others.length > 0) refuse(E.AGAIN)
  if (!all.has(file)) onReleased(file, () => { all.delete(file) })
  all.set(file, { type, path: path as string })
  const state = asyncOf(file)
  state.fd = fd
  if (state.owner.id === 0) state.owner = { type: OWNER.PID, id: pid }
}
