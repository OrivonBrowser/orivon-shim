// A file a thread holds open whose calls may also be made on whatever has its name then. The handle a page opened for a
// thread answers on a turn of the page's event loop, so a page that waits for that thread (page-wait.ts) makes the call on
// the file opened again by its name. Only who opens a file knows that its name stays its own for as long as it is used:
// sqlite/files.ts does, since a database's files are renamed and removed under its lock only.
//
// Kept on `globalThis`: the runtime that sends the call and the app's bundle that opens the file hold a copy of this
// module each.

const KEY = Symbol.for('orivon.shim.by-name')
const holder = globalThis as unknown as Record<symbol, boolean | undefined>

/** Whether the file being opened may be reached by its name as well. */
export const opensByName = (): boolean => holder[KEY] === true

/** Runs `run`, whose synchronous `open` is of a file that keeps its name while it is used. */
export function openedByName<T> (run: () => T): T {
  const outer = holder[KEY]
  holder[KEY] = true
  try {
    return run()
  } finally {
    holder[KEY] = outer
  }
}
