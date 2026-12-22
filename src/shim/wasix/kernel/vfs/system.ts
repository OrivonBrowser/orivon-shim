// What the system under the browser does with a file otherwise than Linux, which is what programs are built for. The page
// can read the same name of the system; a program is not told it.

function platform (): string {
  return (globalThis as { navigator?: { platform?: string } }).navigator?.platform ?? ''
}

/** Windows says "not found" of a path through a file, and moves names by rules of its own (linux-names.ts, names.ts). */
export function onWindows (): boolean {
  return /^win/i.test(platform())
}

/** macOS writes where it is told on a file opened to append, where Linux and Windows write at its end. */
export function appendsWhereTold (): boolean {
  return /^mac/i.test(platform())
}

/** Runs `write` while no other program of the site appends to the file at `key`, whichever family it is of. */
export async function appendingAlone<T> (key: string, write: () => Promise<T>): Promise<T> {
  const { locks } = globalThis.navigator as { locks?: LockManager }
  return locks === undefined ? await write() : await locks.request(`orivon.wasix.append:${key}`, write) as T
}
