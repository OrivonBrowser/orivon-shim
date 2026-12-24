// What one family holds that its processes name to one another, and what of it follows a process: kept by kernel, so
// that the kernel's own file knows only when a process starts as a copy and when one has ended.

import type { Kernel, Process } from '../types.js'
import { QUEUES_MOST, type MessageQueue } from './messages.js'
import { NamedSemaphores } from './named-semaphores.js'
import { PosixQueues } from './posix-queues.js'
import { SETS_MOST, type SemaphoreSet } from './semaphores.js'
import { IpcTable } from './table.js'

export interface IpcState {
  readonly semaphores: IpcTable<SemaphoreSet>
  readonly queues: IpcTable<MessageQueue>
  readonly named: NamedSemaphores
  readonly posix: PosixQueues
}

const states = new WeakMap<Kernel, IpcState>()

export function ipcState (kernel: Kernel): IpcState {
  let state = states.get(kernel)
  if (state === undefined) {
    states.set(kernel, state = { semaphores: new IpcTable(SETS_MOST), queues: new IpcTable(QUEUES_MOST), named: new NamedSemaphores(), posix: new PosixQueues() })
  }
  return state
}

/** `fork`: the child has the same named semaphores open. It owes nothing for `SEM_UNDO`. */
export function ipcForked (kernel: Kernel, parent: Process, child: Process): void {
  states.get(kernel)?.named.forked(parent, child)
}

/** The process has ended; `exec` is not its end, and keeps what `SEM_UNDO` owes. */
export function ipcEnded (kernel: Kernel, process: Process): void {
  for (const set of states.get(kernel)?.semaphores.all() ?? []) set.settle(process)
}
