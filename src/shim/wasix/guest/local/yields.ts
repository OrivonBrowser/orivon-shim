// `sched_yield`. A Worker has no call that gives its processor to whoever is ready, so a thread that yields in a loop holds it.
// Where every processor is held so, what the loops wait for may never come: a thread's Worker is loaded, and a file read, by
// a process of the browser that the system may give a lower priority, and Windows then gives it none. So a thread that has
// done nothing but yield for a while asks the kernel, which holds it for as long as such a thing is on its way. Two threads that
// hand over to one another by yielding, or wait for one that computes, are held by nothing.

import { E } from '../../errno.js'
import type { Guest } from '../types.js'

/** The clock is read once in so many yields: it takes longer than they do. */
const ROUND = 256
/** Yields this close to one another, in the middle of a round, have nothing done between them. */
const NOTHING_MS = 0.02
/** How long a thread yields before it asks; twice as long before each next time where nothing was on its way, up to the most. */
const FREE_MS = 1
const MOST_FREE_MS = 16

/** What each yield of a thread calls. */
export function yielding (guest: Guest): () => void {
  let count = 0
  let last = -Infinity
  let since = 0
  let free = FREE_MS
  const round = (): void => {
    count = 0
    const now = performance.now()
    const idle = now - last < ROUND * NOTHING_MS
    last = now
    if (!idle) { since = now; free = FREE_MS }
    if (now - since < free) return
    const owed = guest.call('$yield') === E.AGAIN
    last = performance.now()
    // Still on its way: the next yield asks at once.
    if (owed) count = ROUND - 1
    else since = last
    free = owed ? FREE_MS : Math.min(MOST_FREE_MS, free * 2)
  }
  return () => { if (++count >= ROUND) round() }
}
