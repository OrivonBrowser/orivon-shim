// The inode of an open file that no folder holds: a standard stream or a socket. Linux gives each its own, and
// programs tell their input from their output by it; `/proc/<pid>/fd` names the same number.

import { inodeFor } from '../../wasi/fds.js'
import type { OpenFile } from './types.js'

const identities = new WeakMap<OpenFile, number>()
let nextIdentity = 1

export function anonymousInode (open: OpenFile): bigint {
  let found = identities.get(open)
  if (found === undefined) identities.set(open, found = nextIdentity++)
  return inodeFor(String(found))
}
