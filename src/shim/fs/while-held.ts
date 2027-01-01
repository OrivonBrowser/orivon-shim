// Windows refuses for a moment to open, make, move or remove what somebody else has open: another realm of the site, or a
// program that looks at every new file. Nothing was done then, so the call is made again, as SQLite's own files for Windows
// do. Not for a call whose refusal is an answer: a folder moved to where one
// is already gets the same words.

import { asThrown } from './errors.js'
import { onWindows } from './host-system.js'

/**
 * What the browser says of a call the system refused. A `denied` says no errno (contracts/errors.ts), so these words alone tell a file that
 * somebody has open from a site with no permission (the broker's io-errors.ts writes them).
 */
const SYSTEM_REFUSED = 'the filesystem operation failed'

/** The waits between tries, in milliseconds: a second in all. */
const WAITS_MS: readonly number[] = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512]
/**
 * How long is waited between two tries after that second, and how many tries a file gets: half a minute of them. A program that looks at every new file may have one
 * for longer than a second on a busy computer; Linux never refuses, so a program is better served late than with an error it does not expect.
 */
const LONG_WAIT_MS = 250
const LONG_TRIES = 130
/** How many tries a second takes: whoever may wait for longer makes sure by then that it is a file that is held. */
export const TRIES_IN_A_SECOND = WAITS_MS.length

/** The wait after the call was refused `tried` times, undefined after a second of them. */
export const waitAfter = (tried: number): number | undefined => WAITS_MS[tried]

/** Whether `error`, as orivon.fs threw it or in Node's words, may say that somebody has the file open. */
export function isHeld (error: unknown): boolean {
  const { code, message, platformCode } = (asThrown(error) ?? {}) as { code?: unknown, message?: unknown, platformCode?: unknown }
  return platformCode === 'EPERM' || platformCode === 'EBUSY' || (code === 'denied' && message === SYSTEM_REFUSED && onWindows())
}

/** What is told of a wait that was longer than a second, so many times at most. */
let mostTold = 20

/** Says on the console that `what` was refused `tried` times since `began` (`performance.now()`), and whether it is done at last. */
export function tellHeld (what: string, tried: number, began: number, done: boolean): void {
  if (tried >= TRIES_IN_A_SECOND && mostTold-- > 0) console.warn(`orivon: Windows refused ${what} for ${Math.round(performance.now() - began)} ms (${tried} tries), a file open elsewhere: ${done ? 'done now' : 'given up'}`)
}

/** Waits before the call that was refused `tried` times is made again; false when it was tried for long enough: a second, or `long`. */
export async function heldAWhile (tried: number, long = false): Promise<boolean> {
  const wait = WAITS_MS[tried] ?? (long && tried < LONG_TRIES ? LONG_WAIT_MS : undefined)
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

/**
 * A call on a file the shim keeps for itself (a record, a mark, the link store's own), made again on Windows for a second at most while
 * somebody has the file open. Elsewhere, and after that second, the refusal is the answer, as it came.
 */
export async function pastHeldRecord<T> (run: () => Promise<T>): Promise<T> {
  for (let tried = 0; ; tried++) {
    try {
      return await run()
    } catch (error) {
      if (!onWindows() || !isHeld(error) || !await heldAWhile(tried)) throw error
    }
  }
}

/** The waits of several calls that share one second: how many of them are spent. */
export interface SharedWaits { tried: number }

/** What is given for a call that is made once. */
export const noWaits = (): SharedWaits => ({ tried: WAITS_MS.length })

/** `pastHeldRecord` for calls that block; `pause` blocks too. Calls given the same `waits` wait for a second between them. */
export function pastHeldRecordSync<T> (run: () => T, pause: (ms: number) => void, waits: SharedWaits = { tried: 0 }): T {
  for (;;) {
    try {
      return run()
    } catch (error) {
      if (!onWindows() || !isHeld(error) || !heldAWhileSync(waits.tried, pause)) throw error
      waits.tried++
    }
  }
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
