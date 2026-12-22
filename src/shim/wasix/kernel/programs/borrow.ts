// A vfork: a thread answers as a child that has no program yet, until it starts one with `exec` or leaves with
// `proc_exit2`. The part that answers fork records it here, and `exec` reads it: the program then starts as the child,
// and the thread goes back to being its parent.

import type { Process, Thread } from '../types.js'

export interface Borrow {
  readonly child: Process
  /** The thread is the parent again. */
  end (): void
}

export const borrows = new WeakMap<Thread, Borrow>()
