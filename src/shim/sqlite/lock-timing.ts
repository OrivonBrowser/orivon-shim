// The busy handler's wait, and the lock folder's times.

import { waitOnPage } from '../worker/page-wait.js'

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
