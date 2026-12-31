// `sem_open` and what works on the semaphore it hands out, by numbers of this host's own: Linux does these in the C
// library, over shared memory.

import { E, refuse } from '../errno.js'
import { SEMAPHORE_VALUE_MOST } from '../ipc-objects/named-semaphores.js'
import { ipcState } from '../ipc-objects/state.js'
import type { Call, WaitOptions } from '../types.js'
import { int, pathAt, pointer } from './linux-files.js'
import { deadline } from './linux-mqueue.js'
import type { LinuxCalls } from './linux.js'

const O_CREAT = 0x1000
const O_EXCL = 0x4000

const named = (call: Call): ReturnType<typeof ipcState>['named'] => ipcState(call.kernel).named

async function wait (call: Call, id: number, until: WaitOptions['until'], once: boolean): Promise<number> {
  const semaphore = named(call).get(call.process, id)
  let blocked = false
  try {
    const taken = await call.wait([semaphore], () => {
      if (semaphore.value > 0) {
        semaphore.value--
        return true
      }
      if (once) refuse(E.AGAIN)
      if (!blocked) { blocked = true; semaphore.waiting++ }
      return undefined
    }, until === undefined ? {} : { until })
    return taken === undefined ? -E.TIMEDOUT : 0
  } finally {
    if (blocked) semaphore.waiting--
  }
}

export const linuxNamedSemaphores: LinuxCalls = {
  [0x4f20]: (call, nameAt, flagsArg, mode, value) => {
    const flags = int(flagsArg)
    return named(call).open(call.process, pathAt(call, nameAt), (flags & O_CREAT) !== 0, (flags & O_EXCL) !== 0, int(mode), pointer(value))
  },
  [0x4f21]: (call, id) => {
    named(call).close(call.process, int(id))
    return 0
  },
  [0x4f22]: (call, nameAt) => {
    named(call).unlink(call.process, pathAt(call, nameAt))
    return 0
  },
  [0x4f23]: (call, id) => {
    const semaphore = named(call).get(call.process, int(id))
    if (semaphore.value >= SEMAPHORE_VALUE_MOST) return -E.OVERFLOW
    semaphore.value++
    semaphore.changed()
    return 0
  },
  [0x4f24]: (call, id, time) => wait(call, int(id), deadline(call, pointer(time)), false),
  [0x4f25]: (call, id) => wait(call, int(id), undefined, true),
  [0x4f26]: (call, id) => named(call).get(call.process, int(id)).value
}
