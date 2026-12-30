// A forked child that is over while its realm stays. It stays for the Workers of the programs it started, which a realm
// that goes before them may leave behind for good (end-later.ts), and for programs it left running. None of the child's
// own code goes on meanwhile: its timers do not fire and its orivon.* calls are not made (liveness.ts, orivon-client.ts),
// and what says to others that it lives is given back. What this package does for the programs goes on, on timers of its own
// (own-timers.ts).
//
// Kept on `globalThis`: the runtime of the child and the program's own bundle hold a copy of this module each.

import { mayMake } from './makes-workers.js'

interface ChildRealm {
  over?: true
  readonly ends: Set<() => void>
  workers?: SharedArrayBuffer | undefined
}

type Holder = Record<symbol, ChildRealm | undefined>
const realm = (scope: object = globalThis): ChildRealm => ((scope as unknown as Holder)[Symbol.for('orivon.shim.child-over')] ??= { ends: new Set() })

interface Calls { forChild: boolean }
const calls = (): Calls => ((globalThis as unknown as Record<symbol, Calls | undefined>)[Symbol.for('orivon.shim.for-child')] ??= { forChild: false })
export const isForChild = (): boolean => calls().forChild

/** `run`, which makes a call for a child of this realm: it is made also once the realm's own code is over. */
export function forChild<T> (run: () => T): T {
  const made = calls()
  const before = made.forChild
  made.forChild = true
  try {
    return run()
  } finally {
    made.forChild = before
  }
}

/** Settles when this realm's child is over, which is never in a realm that goes with its code. */
export const childOver = (): Promise<void> => new Promise((resolve) => { realm().ends.add(resolve) })

/** The code of the child in `scope` has ended. */
export function codeIsOver (scope: object): void {
  const child = realm(scope)
  child.over = true
  const { ends } = child
  for (const end of [...ends]) end()
  ends.clear()
}

export const childIsOver = (): boolean => realm().over === true

/** `cell` is what the child in `scope` was started with. */
export function tellsOfWorkers (scope: object, cell: SharedArrayBuffer | undefined): void { realm(scope).workers = cell }

/** Asked before this realm makes a Worker for a child of its own: false where the realm is being ended. */
export const mayMakeWorker = (): boolean => mayMake(realm().workers)
