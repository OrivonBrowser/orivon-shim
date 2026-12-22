// What a `ChildProcess` holds its own realm with, where that realm is a forked child or a thread and so ends on its
// own: as in Node, the process handle (`ref`, `unref`), each piped output (`child.stdout.unref()`) and the IPC channel
// (`child.channel.unref()`, or `disconnect`), until the child has closed. A page runs until it is closed, so there
// these hold nothing. `process.getActiveResourcesInfo()` lists what is held.

import { ownLiveness, trackHandle } from '../net/handle-ref.js'
import type { ProcessResources } from '../globals-types.js'

const resources = (): ProcessResources | undefined => (globalThis as Record<symbol, ProcessResources | undefined>)[Symbol.for('orivon.process.resources')]

/** One of a child's handles. */
export interface ChildHandle {
  set (held: boolean): void
  release (): void
}

/** A pipe or the channel: held, and listed under Node's `PipeWrap`, until it is released or unref'd. */
export function holdPipe (): ChildHandle {
  const reference = trackHandle(ownLiveness())
  const listed = {}
  let open = true
  resources()?.add('PipeWrap', listed)
  return {
    set: (held) => {
      reference.set(held)
      resources()?.remove(listed)
      if (held && open) resources()?.add('PipeWrap', listed)
    },
    release: () => {
      open = false
      reference.release()
      resources()?.remove(listed)
    }
  }
}

/** The process handle; `child` is the owner `pids.ts` lists as a `ProcessWrap`. */
export function holdProcess (child: object): ChildHandle {
  const reference = trackHandle(ownLiveness())
  let open = true
  return {
    set: (held) => {
      reference.set(held)
      if (!open) return
      resources()?.remove(child)
      if (held) resources()?.add('ProcessWrap', child)
    },
    release: () => {
      open = false
      reference.release()
    }
  }
}
