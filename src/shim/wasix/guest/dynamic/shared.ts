// What other parts of a guest need of its libraries without depending on how they are linked: closures that every thread
// must hold, and the types of the modules that are loaded.

import type { ModuleInfo } from '../../module-info.js'
import type { Guest } from '../types.js'
import type { Session } from './session.js'

export const sessions = new WeakMap<Guest, Session>()

const appliers = new WeakMap<Guest, (slot: number, description: unknown) => void>()
const watchers = new WeakMap<Guest, Array<(info: ModuleInfo) => void>>()

export function closureApplierOf (guest: Guest): ((slot: number, description: unknown) => void) | undefined {
  return appliers.get(guest)
}

export function libraryWatchersOf (guest: Guest): ReadonlyArray<(info: ModuleInfo) => void> {
  return watchers.get(guest) ?? []
}

/** Calls `watcher` with the information of every library this thread loads, those it already has first. */
export function watchLibraries (guest: Guest, watcher: (info: ModuleInfo) => void): void {
  for (const { info } of sessions.get(guest)?.libraries ?? []) watcher(info)
  watchers.set(guest, [...libraryWatchersOf(guest), watcher])
}

/**
 * The closure slots of a program that loads libraries, the same in every thread: `apply` puts a prepared closure into a
 * thread's own table, and is called for each one another thread prepares.
 */
export function sharedClosureStore<D> (guest: Guest, apply: (guest: Guest, slot: number, description: D) => unknown) {
  appliers.set(guest, (slot, description) => { apply(guest, slot, description as D) })
  const session = (): Session => sessions.get(guest) as Session
  return {
    allocate: (): number | undefined => session().takeClosureSlot(),
    // The kernel knows which slots are out, so any thread may free one another took.
    free: (slot: number): void => { session().freeClosureSlot(slot) },
    has: (slot: number): boolean => session().isClosureSlot(slot),
    prepared: (slot: number, description: D): void => { session().closurePrepared(slot, description) }
  }
}
