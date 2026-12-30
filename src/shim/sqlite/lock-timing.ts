// The busy handler's wait, and the lock folder's times.

import { mayBlock, waitOnPage } from '../worker/page-wait.js'
import { runsInPage } from '../worker/runs-in-page.js'

export { lockTiming } from './lock-times.js'

/**
 * Blocks for `ms`: `Atomics.wait` where the thread may block. A page's main thread may not and spins, answering its
 * threads' file calls meanwhile: the lock it waits for may be one of theirs.
 */
export function pause (ms: number): void {
  if (ms <= 0) return
  if (typeof SharedArrayBuffer === 'function') {
    waitOnPage(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    return
  }
  const until = performance.now() + ms
  while (performance.now() < until);
}

/** How long a page has waited, one try after the other, before it is said that it may wait for nothing. */
const TELL_MS = 500
/** The statement around two tries takes less than this. */
const BETWEEN_MS = 100
let waited = 0
let triedAt = -Infinity
let told = false

/**
 * `pause` between two tries for a lock, as `timeout` says. A program that runs in the page cannot give a lock back while the
 * page waits for it, since the page makes its file calls: whoever writes the page is told so, once.
 */
export function pauseForLock (ms: number): void {
  if (performance.now() - triedAt > BETWEEN_MS) waited = 0
  pause(ms)
  waited += ms
  triedAt = performance.now()
  if (told || waited < TELL_MS || mayBlock() || !runsInPage()) return
  told = true
  console.warn("orivon: node:sqlite waits on the page for a database that is locked, and a program started with `inPage` runs in the same page. If that program has the lock it cannot give it back meanwhile: the page makes its file calls, and `timeout` holds the page. Open the database in a worker_threads.Worker, start the program without `inPage`, or set no `timeout` and try again from a timer.")
}
