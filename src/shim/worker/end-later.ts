// How the Worker of a WASIX program that is over ends. A Worker that ends the Workers it made and then closes itself may never be ended by
// the browser: it stays with them, each with the program's memory, and a later `terminate()` of the page changes nothing. So it does not
// close itself: once its threads' Workers are gone it says that it is over (runtime-spawn-wasix.ts), and whoever made it ends it.
// That is heard where it is made (`endsWhenOver`), so it holds for every start, whatever became of the program or of who asked for it.

import type { Resources } from '../wasix/kernel/limits.js'
import { laterStill } from './own-timers.js'
import { ends, letGo, type Tab } from '../wasix/tab-share.js'
import { WORKER_THREADS_SYMBOL } from './symbols.js'

/** How long a Worker waits to be ended by its maker, which may be gone or an older build, before it closes itself after all. */
const CLOSE_MS = 5000
/** It is over within two minutes of its program's end, mostly in one second (runtime-spawn-wasix.ts); this is for one that never says so. */
export const ENDED_WORKER_MS = 125_000

/** `worker`, ended once it says that it is over. */
export function endsWhenOver<T extends Pick<Worker, 'addEventListener' | 'terminate'>> (worker: T): T {
  worker.addEventListener('message', ({ data }: MessageEvent<{ readonly type?: unknown } | undefined>) => { if (data?.type === 'over') worker.terminate() })
  return worker
}

/** In the Worker: everything it had to do is done. */
export function sayOver (scope: { postMessage: (message: { type: 'over' }, transfer: Transferable[]) => void, close: () => void }): void {
  scope.postMessage({ type: 'over' }, [])
  laterStill(() => { scope.close() }, CLOSE_MS)
}

/** How long a thread whose program is over stays for its Worker to say so, where nothing else holds it. */
const THREAD_HOLDS_MS = 1000

/** What a start counted for the page goes with its Worker, which says so itself unless it was ended first. */
export function rowEnds (resources: Pick<Resources, 'tab'> | undefined): void {
  const tab = resources?.tab
  if (tab === undefined) return
  ends(tab)
  laterStill(() => { letGo(tab) }, ENDED_WORKER_MS)
}

/** How long the Worker of a forked child or of a thread takes to be gone once it was ended, with those it made. */
const REALM_ENDS_MS = 3000

/** What a forked child or a thread was counted for, and all it started, goes a moment after its Worker was ended. */
export function realmEnds (tab: Tab | undefined): void {
  if (tab === undefined) return
  ends(tab)
  laterStill(() => { letGo(tab) }, REALM_ENDS_MS)
}

/** A start that has no Worker, or has one no more, holds nothing. */
export function rowUnused (resources: Pick<Resources, 'tab'> | undefined): void {
  if (resources?.tab !== undefined) letGo(resources.tab, false)
}

/** The same for one whose program was killed and that has not answered within a second. */
export const KILLED_WORKER_MS = 60_000
/** How long a forked child that made Workers of its own has to hear that it is killed (`childLeaves`). */
export const KILLED_CHILD_MS = 2000

/** Its Worker is another realm's, which waits for what is here waited for (hosted-workers.ts). */
const endedByRoot = (worker: object): boolean => (worker as { readonly rootEnds?: true }).rootEnds === true

/**
 * Has a program's Worker leave whatever its start has come to: it is killed if it runs, and never runs if it does not. The Worker is
 * ended at its own word, a moment later, as after any program: ended from outside while those it made still load, it may stay for good.
 */
export function leaves (worker: Pick<Worker, 'terminate'> & { postMessage: (message: { readonly type: 'leave' }) => void }): void {
  if (!endedByRoot(worker)) worker.postMessage({ type: 'leave' })
  endLater(worker, KILLED_WORKER_MS)
}

/**
 * The same for a forked child that made Workers for programs of its own. Its files and sockets are closed as it is told, and its code
 * stops as it hears, which it says (`leaving`): from then on it waits for those programs, some still starting. One that computes and hears nothing is ended.
 */
export function childLeaves (worker: Parameters<typeof leaves>[0] & EventTarget): void {
  // Another realm ends it, which is all this one can ask, and nothing is heard of it here.
  if (endedByRoot(worker)) { worker.terminate(); return }
  let heard = false
  worker.addEventListener('message', (event) => { if ((event as MessageEvent<{ readonly type?: unknown } | undefined>).data?.type === 'leaving') heard = true })
  leaves(worker)
  laterStill(() => { if (!heard) { worker.terminate(); worker.dispatchEvent(new MessageEvent('message', { data: { type: 'over' } })) } }, KILLED_CHILD_MS)
}

/** The same for one that was told of no program: nobody but the page knows that `tab` was counted for it. */
export function leavesUnused (worker: Worker, tab: Tab | undefined): void {
  const gone = (): void => { if (tab !== undefined) letGo(tab) }
  worker.addEventListener('message', ({ data }: MessageEvent<{ readonly type?: unknown } | undefined>) => { if (data?.type === 'over') gone() })
  leaves(worker)
  if (tab !== undefined) ends(tab)
  laterStill(gone, KILLED_WORKER_MS)
}

// Kept on `globalThis`: the runtime of a forked child and the program's own bundle hold a copy of this module each.
const ENDING = Symbol.for('orivon.shim.workers-ending')
type Ending = Set<Promise<void>>

/** Settles once every program's Worker that this realm waits for is over; undefined where there is none. A realm that is ended before then may leave them, each with its program's memory, for as long as the page lives. */
export function programsOver (): Promise<void> | undefined {
  const ending = (globalThis as unknown as Record<symbol, Ending | undefined>)[ENDING]
  return ending === undefined || ending.size === 0 ? undefined : Promise.allSettled([...ending]).then(() => {})
}

/** How long after its last word a Worker may still be going: its maker, ended in between, would stay with it. */
const GOING_MS = 500

/** Ends a program's Worker that should be over by then, where it is not. Ended before its threads' are gone it may leave them for good. */
export function endLater (worker: { terminate: () => void } | undefined, most: number = ENDED_WORKER_MS): void {
  if (worker !== undefined && endedByRoot(worker)) { worker.terminate(); return }
  const over = new Promise<void>((resolve) => {
    (worker as Partial<Worker> | undefined)?.addEventListener?.('message', ({ data }: MessageEvent<{ readonly type?: unknown } | undefined>) => { if (data?.type === 'over') resolve() })
    laterStill(() => { worker?.terminate(); resolve() }, most)
  })
  if (worker === undefined) return
  if ((globalThis as unknown as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] !== undefined) {
    // A thread is ended by its maker as soon as it is over: it stays a moment for this Worker, held by a timer as its program's are.
    const holds = setTimeout(() => {}, THREAD_HOLDS_MS)
    void over.then(() => { clearTimeout(holds) })
  }
  const ending = (globalThis as unknown as Record<symbol, Ending | undefined>)[ENDING] ??= new Set()
  const gone = over.then(() => new Promise<void>((resolve) => { laterStill(resolve, GOING_MS) }))
  ending.add(gone)
  void gone.then(() => { ending.delete(gone) })
}
