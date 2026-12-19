// fdatasync, fdatasyncSync and fsyncSync. The handle has one durability primitive (handle.ts's `sync`), so fdatasync
// is the same call as fsync under the name Node gives it in its errors. The descriptor families are the ones
// `fs.open` and `fs.openSync` keep: `fdatasync` takes a descriptor from the first, the synchronous forms one from the
// second, which only a Worker of a cross-origin isolated site can hold, so on the page they fail `EBADF`.

import { callbackArgument } from './argument-checks.js'
import { assertFd, asyncHandleOf, syncHandleOf, type NodeCallback } from './handle.js'
import { fromEventLoop, queueFromEventLoop } from '../uncaught.js'

/** `fs.fdatasync(fd, callback)`: the callback is checked first, then the descriptor; an unknown one reaches the callback, never the caller. */
export function fdatasync (fd: number, callback: NodeCallback<void>): void {
  const done = callbackArgument<NodeCallback<void>>(callback)
  assertFd(fd)
  const handle = asyncHandleOf(fd, 'fdatasync')
  if (handle instanceof Error) { queueFromEventLoop(() => { done(handle) }); return }
  handle.datasync().then(
    () => { fromEventLoop(() => { done(null) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

export function fsyncSync (fd: number): void {
  assertFd(fd)
  syncHandleOf(fd, 'fsync').sync('fsync')
}

export function fdatasyncSync (fd: number): void {
  assertFd(fd)
  syncHandleOf(fd, 'fdatasync').sync('fdatasync')
}
