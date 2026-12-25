// A two-way stream between a program and whoever runs its kernel: a socket pair as `socketpair` makes one, with one end in
// the program's table and this one here, which waits with a wait no signal ends, for it is no thread of the program. A
// kernel made with `ipc` starts its program with one at descriptor 3; a child's pipes past stderr are more of the same
// (../../worker/wasix-descriptors.ts).

import { budgetOf } from './budget.js'
import { waitFor, type Waiter } from './call.js'
import { createSocketPair, type UnixSocket } from './sockets/unix.js'
import type { Caller, Kernel, OpenFile, Process } from './types.js'

export interface ProgramIpc {
  /** What the program wrote, at most `max` bytes of it; an empty array once it has closed its end, or has ended. */
  read (max: number): Promise<Uint8Array>
  /** Resolves once all of `data` is on its way, waiting while the program does not read; rejects with EPIPE once it cannot. */
  write (data: Uint8Array): Promise<void>
  /** No more will be written: the program reads end of file, and may still write. */
  end (): void
  /** No more will be read: what the program writes from now on fails with EPIPE. */
  cancel (): void
  /** Lets go of the stream both ways. */
  close (): void
}

/** A caller that is no thread of the program: it only waits. */
function hostCaller (kernel: Kernel, process: Process): Caller {
  const waiter: Waiter = { ended: false, channel: { hasFlag: () => false }, waits: new Set() }
  return { kernel, process, wait: async (sources, check, options) => await waitFor(waiter, sources, check, options) }
}

function hostEnd (end: UnixSocket, call: Caller): ProgramIpc {
  let closed = false
  return {
    read: async (max) => {
      try {
        if (closed) return new Uint8Array(0)
        const got = await end.recv(call, max, {})
        // Whoever runs the kernel has no descriptor to put a sent file at, so it is let go.
        got.attached?.drop()
        return got.data
      } catch {
        // A program that ended with something unread resets the stream, which is its end all the same.
        return new Uint8Array(0)
      }
    },
    write: async (data) => {
      for (let at = 0; at < data.length;) at += await end.send(call, data.subarray(at), { noSignal: true })
    },
    end: () => { end.shutdown(false, true) },
    cancel: () => { end.shutdown(true, false) },
    close: () => {
      if (closed) return
      closed = true
      end.release()
    }
  }
}

/** A new stream for `process`: the file for its table, and the end that stays with whoever runs the kernel. */
export function createProgramIpc (kernel: Kernel, process: Process): { readonly file: OpenFile, readonly page: ProgramIpc } {
  const { pid, credentials: { uid, gid } } = process
  const [file, end] = createSocketPair('stream', budgetOf(kernel), { pid, uid, gid })
  return { file, page: hostEnd(end, hostCaller(kernel, process)) }
}
