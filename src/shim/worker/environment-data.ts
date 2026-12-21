// `worker_threads.getEnvironmentData` and `setEnvironmentData`: one `Map` per realm, kept under a registered symbol so
// that every bundle's copy of the polyfill, and the `Worker` that starts a thread (../child-process/thread.ts), read the
// same one. A thread starts with a copy of its creator's data, taken when the `Worker` is constructed, and what it sets
// afterwards stays in it and in the threads it starts later, never reaching the thread that started it.

import { ENVIRONMENT_DATA_SYMBOL } from './symbols.js'

type Holder = Record<symbol, Map<unknown, unknown> | undefined>

/** The environment data of `scope`'s realm, created empty on first use. */
export function environmentDataOf (scope: object = globalThis): Map<unknown, unknown> {
  const holder = scope as Holder
  return holder[ENVIRONMENT_DATA_SYMBOL] ??= new Map()
}

/**
 * What a thread started now is given: a structured clone, so a value changed afterwards is not seen by the thread, and
 * a value that cannot be cloned (a function, a Symbol) throws `DataCloneError` from the constructor, as in Node.
 */
export function snapshotEnvironmentData (): Map<unknown, unknown> {
  const data = environmentDataOf()
  return data.size === 0 ? new Map() : structuredClone(data)
}

/** Makes the data a thread started with the thread's own, before any of its code runs. */
export function seedEnvironmentData (scope: object, data: ReadonlyMap<unknown, unknown>): void {
  ;(scope as Holder)[ENVIRONMENT_DATA_SYMBOL] = new Map(data)
}
