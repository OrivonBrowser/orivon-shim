// Windows refuses for a moment to open, make, move or remove what somebody else has open: another realm of the site, or a
// program that looks at every new file. Nothing was done then, so the call is made again, as SQLite's own files for Windows
// do. Not for a call whose refusal is an answer: a folder moved to where one
// is already gets the same words.

import { onWindows } from './host-system.js'

/**
 * What the browser says of a call the system refused. A `denied` says no errno (contracts/errors.ts), so these words alone tell a file that
 * somebody has open from a site with no permission (the broker's io-errors.ts writes them).
 */
const SYSTEM_REFUSED = 'the filesystem operation failed'

/** The waits between tries, in milliseconds: a second in all. */
const WAITS_MS: readonly number[] = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512]

/** Whether `error`, as orivon.fs threw it, may say that somebody has the file open. */
export function isHeld (error: unknown): boolean {
  const { code, message, platformCode } = (error ?? {}) as { code?: unknown, message?: unknown, platformCode?: unknown }
  return platformCode === 'EPERM' || platformCode === 'EBUSY' || (code === 'denied' && message === SYSTEM_REFUSED && onWindows())
}

/** Waits before the call that was refused `tried` times is made again; false when it was tried for long enough. */
export async function heldAWhile (tried: number): Promise<boolean> {
  const wait = WAITS_MS[tried]
  if (wait === undefined) return false
  await new Promise((resolve) => { setTimeout(resolve, wait) })
  return true
}

/** `heldAWhile` for a caller that cannot wait otherwise than by blocking. */
export function heldAWhileSync (tried: number, pause: (ms: number) => void): boolean {
  const wait = WAITS_MS[tried]
  if (wait === undefined) return false
  pause(wait)
  return true
}

/** What a caller gets that waited for nothing: the system's own refusal, and not that of the site's permission, which `denied` reads as (node-errors.ts). */
function stillHeld (error: unknown): Error {
  const { message, platformCode = 'EPERM' } = error as { message?: unknown, platformCode?: string }
  return Object.assign(new Error(String(message)), { name: 'OrivonError', code: 'internal', platformCode })
}

/** `run`, whose calls block, made again while what it needs is held; `pause` blocks too. */
export function whileHeldSync<T> (run: () => T, pause: (ms: number) => void): T {
  for (let tried = 0; ; tried++) {
    try {
      return run()
    } catch (error) {
      if (!isHeld(error)) throw error
      if (!heldAWhileSync(tried, pause)) throw stillHeld(error)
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
      if (!await heldAWhile(tried)) throw stillHeld(error)
    }
  }
}
