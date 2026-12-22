// The numbers a thread knows itself by, and how many can run at once.

import { E } from '../../errno.js'
import type { LocalFamily } from '../types.js'

export const identityFunctions: LocalFamily = (guest) => ({
  thread_id: (tidPtr: number) => {
    guest.memory.u32(tidPtr, guest.run.tid)
    return E.SUCCESS
  },
  thread_parallelism: (countPtr: number) => {
    guest.memory.u32(countPtr, globalThis.navigator?.hardwareConcurrency ?? 1)
    return E.SUCCESS
  }
})
