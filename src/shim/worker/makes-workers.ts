// Whether a forked child has made a Worker of its own, in a cell it shares with whoever ends it. A Worker that is ended while those it
// made still load stays for good with them (end-later.ts), so a child that made any is told to leave, and only one that made
// none is ended at once. The two are settled by one exchange: a child that is being ended makes no Worker any more. A message
// would come late where the maker's thread is busy, which is when many children are started and killed.

const enum Cell { None = 0, Made = 1, Ended = 2 }

/** For the start of a child; none where the site shares no memory, and then no program of a child has Workers either. */
export const workersCell = (): SharedArrayBuffer | undefined =>
  typeof SharedArrayBuffer === 'function' && (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated !== false ? new SharedArrayBuffer(4) : undefined

/** The child is to be ended: whether that can be done at once. */
export const endsAtOnce = (cell: SharedArrayBuffer | undefined): boolean =>
  cell === undefined || Atomics.compareExchange(new Int32Array(cell), 0, Cell.None, Cell.Ended) !== Cell.Made

/** In the child, before it makes one: false where it is being ended. */
export const mayMake = (cell: SharedArrayBuffer | undefined): boolean =>
  cell === undefined || Atomics.compareExchange(new Int32Array(cell), 0, Cell.None, Cell.Made) !== Cell.Ended
