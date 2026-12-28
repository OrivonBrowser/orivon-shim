// The count a write answered, where the rest is to be written after it: a write that takes nothing of what is left
// would be asked for ever, and is a disk with no room.

import { fsError } from './paths.js'

export function progress (written: number, left: number): number {
  if (written > 0 || left === 0) return written
  throw fsError('ENOSPC', 'no space left on device', 'write')
}
