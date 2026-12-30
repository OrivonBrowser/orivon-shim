// What the system under the browser does with a file otherwise than Linux, whose rules `fs` and the WASI hosts keep. The
// page can read the same name of the system; a program is not told it.

function platform (): string {
  return (globalThis as { navigator?: { platform?: string } }).navigator?.platform ?? ''
}

/** Windows says "not found" of a path through a file, and puts a folder renamed onto a file in its place, losing the file. */
export function onWindows (): boolean {
  return /^win/i.test(platform())
}

/**
 * Whether the disk may take `A` and `a` for one name, as Windows' do and macOS' as they come. By the system's name and not
 * by trying: a file made to find out could be left behind, and on a disk of these systems that does tell them apart the
 * same rule gives the same answers (name-lists.ts).
 */
export function mayFoldNames (): boolean {
  return /^(?:win|mac)/i.test(platform())
}

/** macOS writes where it is told on a file opened to append, where Linux and Windows write at its end. */
export function appendsWhereTold (): boolean {
  return /^mac/i.test(platform())
}

/** Runs `write` while nothing else of the site appends to the file at `key`, a WASIX program included. A synchronous call cannot wait its turn. */
export async function appendingAlone<T> (key: string, write: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks
  return locks === undefined ? await write() : await locks.request(`orivon.append:${key}`, write) as T
}
