// The stat a listing makes of each entry to learn its kind (`readdir` with `withFileTypes`, `opendir`, `glob`, the walks
// built on them). `orivon.fs.readdir` answers names only, so every entry costs a call of its own, and the origin's call
// budget is finite: a folder of a few hundred entries spends it in one listing. An entry that vanished between the
// listing and its stat has no kind, as Node's own Dirent of an entry gone before its lstat. Nothing else reads as an
// unknown kind: the limiter's refusal is waited out and any failure that stays is thrown as Node's error for the stat.
//
// A refused stat asks again as every asynchronous fs call does (paths.ts's `guarded`, through the realm's one line of
// refused calls: limit-retry.ts's `retryLimitedInLine`), so the listing's stats and the app's other calls are served in the
// order they were refused. A stat fails only when the limiter refuses it through all of its own pauses
// (`LIMIT_RETRY_DELAYS_MS`, about five seconds), which is no busy limiter but a stuck one.

import { createCallQueue } from '../limit-retry.js'
import type { FileStat } from '../../contracts/handles.js'
import { guarded } from './paths.js'
import type { FsCall } from './errors.js'
import { guardedSync } from './sync-orivon.js'

/**
 * How many entries of one listing are stat-ed at a time. The rest wait in order, so a listing of a large folder neither
 * queues every entry ahead of the other calls of the realm (`fsQueue` is first come, first served) nor spends the budget
 * in a single burst.
 */
export const LISTING_STATS_AT_ONCE = 32

/** Whether `error` says the entry is not there: Node's `ENOENT`, or the broker's own `notFound` where it named no errno. */
export function isVanished (error: unknown): boolean {
  const failure = error as { code?: unknown, orivonCode?: unknown } | null
  return failure?.code === 'ENOENT' || failure?.code === 'notFound' || failure?.orivonCode === 'notFound'
}

/** An error that says an entry vanished reads as no stat; any other is the stat's own failure. */
function vanishedAsUnknown (error: unknown): undefined {
  if (isVanished(error)) return undefined
  throw error
}

/** The stats of one listing: how many run at once, and what a stat that fails does to the others. */
export interface Listing {
  /** `one` for each name, in order, at most `LISTING_STATS_AT_ONCE` at a time; the answers keep the names' order. When one fails, the names not yet started are never asked, and the stats waiting for their turn give it back. */
  each: <T>(names: readonly string[], one: (name: string) => Promise<T>) => Promise<T[]>
  /** The stat `run` makes of one entry (a call that is not asked again, whose raw error it maps): none when it vanished, the host's answer otherwise. */
  stat: (run: () => Promise<FileStat>, call: FsCall) => Promise<FileStat | undefined>
}

export function createListing (): Listing {
  const slots = createCallQueue(LISTING_STATS_AT_ONCE)
  let failure: { readonly error: unknown } | undefined
  const stopped = (): void => { if (failure !== undefined) throw failure.error }
  return {
    each: async (names, one) => await Promise.all(names.map(async (name) => await slots(async () => {
      stopped()
      try {
        return await one(name)
      } catch (error) {
        failure ??= { error }
        throw error
      }
    }))),
    stat: async (run, call) => {
      try {
        return await guarded(run, call, undefined, stopped)
      } catch (error) {
        return vanishedAsUnknown(error)
      }
    }
  }
}

/** How long a refused call of a synchronous walk is waited for before the refusal is the answer. */
const WALK_WAIT_MS = 10_000

/** Waits `ms`, spinning where the thread may not block: a page's main thread, on which `Atomics.wait` throws. */
function pass (ms: number): void {
  const until = performance.now() + ms
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    while (performance.now() < until) { /* the budget refills as time passes */ }
  }
}

/**
 * `run`, a synchronous call of a walk (a listing, or a stat of what it listed), asked again while the origin's call budget
 * refuses it, on the page's main thread too: a walk makes far more calls than one budget holds, and the alternative is a
 * walk that stops in the middle.
 */
export function waitedOut<T> (run: () => T): T {
  const deadline = performance.now() + WALK_WAIT_MS
  for (let pause = 10; ; pause = Math.min(pause * 2, 200)) {
    try {
      return run()
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'limit' || performance.now() >= deadline) throw error
      pass(pause)
    }
  }
}

/** `Listing#stat`, blocking: the synchronous listing's stat of one entry, asked again as every synchronous call is. */
export function entryStatSync (run: () => FileStat, call: FsCall): FileStat | undefined {
  try {
    return waitedOut(() => guardedSync(run, call))
  } catch (error) {
    return vanishedAsUnknown(error)
  }
}
