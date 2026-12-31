// The timers this package sets in a forked child for what outlasts the child's own code (child-over.ts).
//
// Kept on `globalThis`: the runtime of the child and the program's own bundle hold a copy of this module each.

type Later = (run: () => void, ms: number) => unknown
const ownTimers = Symbol.for('orivon.shim.own-timers')

/** The `setTimeout` that `scope` had before the child's own was put in its place. */
export function keepTimers (scope: object, set: Later): void { (scope as Record<symbol, unknown>)[ownTimers] = set }

/** `run` in `ms`, also once the child is over. Such a wait keeps no child alive, whose timers hold it as Node's do. */
export function laterStill (run: () => void, ms: number): void {
  (((globalThis as unknown as Record<symbol, Later | undefined>)[ownTimers] ?? setTimeout)(run, ms) as { unref?: () => void }).unref?.()
}
