// A descriptor a WASIX program sends to its parent over a pipe past stderr or the IPC channel: the parent has no
// descriptor to give it, so the file is let go.

import { expect, it, vi } from 'vitest'
import { Ancillary, credentialsOf } from '../../wasix/kernel/sockets/ancillary.js'
import { waitFor, type Waiter } from '../../wasix/kernel/call.js'
import type { UnixSocket } from '../../wasix/kernel/sockets/unix.js'
import type { Call, Kernel, OpenFile, Process } from '../../wasix/kernel/types.js'
import { ChildDescriptors } from '../wasix-descriptors.js'

it.each([['a pipe past stderr', [3], undefined], ['the IPC channel', [], 3]] as const)('lets go of a file sent over %s', async (_where, pipes, ipc) => {
  let theirs: UnixSocket | undefined
  const process = { pid: 7, credentials: { uid: 1, gid: 1 }, fds: { set: async (_fd: number, file: UnixSocket) => { theirs = file } } } as unknown as Process
  const descriptors = new ChildDescriptors({ post: () => {}, onMessage: () => {} }, pipes, ipc)
  descriptors.attach({} as Kernel, process)

  const release = vi.fn()
  const sent = { release } as unknown as OpenFile
  const waiter: Waiter = { ended: false, channel: { hasFlag: () => false }, waits: new Set() }
  const call = { process, thread: waiter, wait: async (...args: Parameters<Call['wait']>) => await waitFor(waiter, ...args) } as unknown as Call
  await theirs!.send(call, new TextEncoder().encode('{}\n'), { attached: new Ancillary(credentialsOf(process), [sent]), noSignal: true })

  await vi.waitFor(() => { expect(release).toHaveBeenCalledOnce() })
})
