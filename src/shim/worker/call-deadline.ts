// A synchronous call that must not be carried out late. A thread's call is a message to the page, which carries it out
// when its event loop turns: one made just before the page was busy for a minute is carried out a minute later, whatever
// the thread learnt since. A caller whose right to a file ends at a known time (sqlite/lock-folder.ts) says so here, and
// the end that carries the call out (orivon-server.ts, fs/sync-agent-worker.js) refuses it after that time.
//
// Kept on `globalThis`: the runtime that sends the call and the app's bundle that sets the time hold a copy of this
// module each.

const KEY = Symbol.for('orivon.shim.call-deadline')
const holder = globalThis as unknown as Record<symbol, number | undefined>

/** The time, in `Date.now()`'s clock, after which the call being made must not be carried out. */
export const callDeadline = (): number | undefined => holder[KEY]

/** Runs `run`, whose synchronous calls are refused where they would be carried out after `time`. The earliest of several holds. */
export function carriedOutBefore<T> (time: number, run: () => T): T {
  const outer = holder[KEY]
  holder[KEY] = outer === undefined ? time : Math.min(outer, time)
  try {
    return run()
  } finally {
    holder[KEY] = outer
  }
}

/** Throws where a call sent with `before` is late. */
export function refuseLate (before: number | undefined): void {
  if (before !== undefined && Date.now() > before) {
    throw Object.assign(new Error('the call was carried out too late: what it was made under may have ended'), { name: 'OrivonError', code: 'timeout', platformCode: 'ETIMEDOUT' })
  }
}
