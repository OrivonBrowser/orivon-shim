// Windows refuses for a moment to open, make, move or remove what somebody else has open: another realm of the site, or a
// program that looks at every new file. Nothing was done then, so the call is made again, as SQLite's own files for Windows
// do. The browser hands the refusal over as it came. Not for a call whose refusal is an answer: a folder moved to where one
// is already gets the same words.

/** The waits between tries, in milliseconds: a second in all. */
const WAITS_MS: readonly number[] = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512]

/** Whether `error`, as orivon.fs threw it, says that somebody has the file open. A path the site may not touch is `denied` with no such code. */
export function isHeld (error: unknown): boolean {
  return ['EPERM', 'EBUSY'].includes(String((error as { platformCode?: unknown } | null)?.platformCode))
}

/** What a caller gets that waited for nothing: the system's own refusal, and not that of the site's permission, which `denied` reads as (node-errors.ts). */
function stillHeld (error: unknown): Error {
  const { message, platformCode } = error as { message?: unknown, platformCode: string }
  return Object.assign(new Error(String(message)), { name: 'OrivonError', code: 'internal', platformCode })
}

/** `run`, whose calls block, made again while what it needs is held; `pause` blocks too. */
export function whileHeldSync<T> (run: () => T, pause: (ms: number) => void): T {
  for (let tried = 0; ; tried++) {
    try {
      return run()
    } catch (error) {
      if (!isHeld(error)) throw error
      const wait = WAITS_MS[tried]
      if (wait === undefined) throw stillHeld(error)
      pause(wait)
    }
  }
}

/** `run`, made again while what it needs is held. */
export async function whileHeld<T> (run: () => Promise<T>): Promise<T> {
  for (let tried = 0; ; tried++) {
    try {
      return await run()
    } catch (error) {
      if (!isHeld(error)) throw error
      const wait = WAITS_MS[tried]
      if (wait === undefined) throw stillHeld(error)
      await new Promise((resolve) => { setTimeout(resolve, wait) })
    }
  }
}
