// Robust mutexes of a process that ends while holding them, as Linux's kernel does it: each lock word on the thread's
// list that names the thread is marked "owner died" and one waiter is woken. A thread that leaves by `pthread_exit`
// does this itself.

import type { Call, Process } from '../types.js'
import { wakeFutex } from './futex.js'

const OWNER = 0x3fffffff
const DIED = 0x40000000
const WAITERS = 0x80000000
/** Linux's ROBUST_LIST_LIMIT. */
const MOST = 2048

const lists = new WeakMap<Process, Map<number, number>>()

/** `struct { void *head; long off; void *pending; }`: the list of the thread `tid`. */
function release ({ memory, rawMemory }: Pick<Process, 'memory' | 'rawMemory'>, tid: number, list: number): void {
  const off = memory.readU32(list + 4) | 0
  const mark = (entry: number): void => {
    const at = (entry + off) >>> 0
    const value = memory.readU32(at)
    if ((value & OWNER) !== tid) return
    memory.u32(at, ((value & WAITERS) | DIED) >>> 0)
    wakeFutex(rawMemory, memory.upper, at)
  }
  let entry = memory.readU32(list)
  for (let taken = 0; entry !== list && entry !== 0 && taken < MOST; taken++) {
    mark(entry)
    entry = memory.readU32(entry)
  }
  const pending = memory.readU32(list + 8)
  if (pending !== 0) mark(pending)
}

/** `set_robust_list`. */
export function keepRobustList (call: Call, list: number): void {
  const { process, thread } = call
  let held = lists.get(process)
  if (held === undefined) {
    const made = new Map<number, number>()
    lists.set(process, held = made)
    process.cleanups.add(() => {
      lists.delete(process)
      // The memory as it is now: the process may have another by the time its threads have stopped.
      const held = { memory: process.memory, rawMemory: process.rawMemory }
      call.kernel.whenStopped(process, () => {
        for (const [tid, at] of made) {
          try { release(held, tid, at) } catch (error) { if (!(error instanceof RangeError)) throw error }
        }
      })
    })
  }
  held.set(thread.tid, list)
}
