// What ends when a process closes a descriptor of a file, any one and not only the last: its record locks on the file,
// and a message queue's promise to tell it. A table holds one hook, its own process's, however often that is asked for.

import type { DescriptorTable, OpenFile, Process } from './types.js'

export type Closing = (process: Process, file: OpenFile) => void

interface Watched {
  readonly told: Set<Closing>
  readonly hook: NonNullable<DescriptorTable['onClosed']>
}

const watched = new WeakMap<Process, Watched>()

/** `told` must be one function for each thing done: it is kept once however often it is given. */
export function onClosing (process: Process, fds: DescriptorTable, told: Closing): void {
  let own = watched.get(process)
  if (own === undefined) {
    const all = new Set<Closing>()
    // A table an `exec` left behind closes its descriptors too, and a forked child's copy starts with its parent's hook.
    own = { told: all, hook: (table, file) => { if (process.fds === table) for (const each of all) each(process, file) } }
    watched.set(process, own)
  }
  own.told.add(told)
  fds.onClosed = own.hook
}
