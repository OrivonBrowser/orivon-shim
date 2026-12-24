// A server registers with `mq_notify` again for each message: the process's descriptors keep one hook and one cleanup
// for it however often that is.

import { expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { linuxMqueue } from '../kernel/calls/linux-mqueue.js'
import { QueueFile } from '../kernel/ipc-objects/queue-file.js'
import { ipcState } from '../kernel/ipc-objects/state.js'
import type { Call, DescriptorTable, Kernel, Process } from '../kernel/types.js'

it('adds no hook and no cleanup for each registration', () => {
  const kernel = {} as Kernel
  const process = { pid: 2, credentials: { uid: 1, euid: 1, gid: 1, egid: 1, groups: [1] }, cleanups: new Set<() => void>() } as unknown as Process
  const queue = ipcState(kernel).posix.open(process, 'again', true, false, 0o600, undefined, 6)
  const file = new QueueFile(queue, true, true, 0)
  const fds = { need: () => ({ file }) } as unknown as DescriptorTable
  Object.assign(process, { fds })
  const memory = new GuestMemory()
  const bytes = new WebAssembly.Memory({ initial: 1 })
  memory.bind(bytes)
  // `sigev_notify` is SIGEV_NONE.
  new DataView(bytes.buffer).setUint32(1032, 1, true)
  const call = { kernel, process, fds, memory } as unknown as Call
  const register = (): unknown => (linuxMqueue[184] as (call: Call, fd: bigint, event: bigint) => unknown)(call, 3n, 1024n)

  register()
  const hook = fds.onClosed
  for (let index = 0; index < 1000; index++) {
    queue.notification = undefined
    expect(register()).toBe(0)
  }
  expect(fds.onClosed).toBe(hook)
  expect(process.cleanups.size).toBe(1)

  fds.onClosed!(fds, file)
  expect(queue.notification).toBeUndefined()
})
