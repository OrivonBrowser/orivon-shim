// Linux moves a file onto one that is open, and a folder with open files in it. Windows refuses both, so there the open file
// is moved out of the way and removed once its name is taken, and the folder's files are given back and opened again by
// their new names. Between the two moves of the first the name leads nowhere, which another program can see. Shared by
// `fs.rename` and `fs.renameSync` (open-moves.ts) and the WASI hosts (../wasix/kernel/vfs/names.ts).
//
// What is in the way may be open where nobody here can tell: in another realm of the site or another program, or in a handle
// that is just being opened or closed. Such a refusal passes, so the rename is made again for a while (while-held.ts); a
// file that stays open is then moved aside like one of our own.

import { onWindows } from './host-system.js'
import { heldAWhile, heldAWhileSync, isHeld } from './while-held.js'
import { LIMIT_RETRY_DELAYS_MS, retryLimited } from '../limit-retry.js'

export interface OpenNames {
  readonly rename: (from: string, to: string) => Promise<void>
  readonly rm: (path: string) => Promise<void>
  /** What is at `path`, undefined where nothing is; rejects where that cannot be told. */
  readonly stat: (path: string) => Promise<{ readonly isFile: boolean } | undefined>
  /** Whether the file at `path` is held open here. */
  readonly holds: (path: string) => boolean
  /** Gives back every file held open inside `folder`, to be opened again later. False when there was none left to give. */
  readonly giveBackIn: (folder: string) => Promise<boolean>
  /** Runs what leaves `path` with nothing at it for a moment, which whoever can be told of waits for. */
  readonly without?: (path: string, run: () => Promise<void>) => Promise<void>
}

export type InTurn = <T>(run: () => Promise<T>) => Promise<T>

/**
 * A queue of renames. Each runs when every one asked of the queue before it is over: two onto one name, or of one folder and
 * another inside it, each see what the one before left. A rename that ends in one of another queue needs a queue of its own.
 */
export function turns (): InTurn {
  let last: Promise<unknown> = Promise.resolve()
  return async (run) => {
    const turn = last.then(run)
    last = turn.catch(() => {})
    return await turn
  }
}

/** The queue of this realm's `fs`. */
export const inTurn: InTurn = turns()

const asideOf = (path: string): string => `${path}.replaced-${crypto.randomUUID()}`

/** How often a rename is made again before a file that somebody else has open is moved aside: after some 60 ms. */
const TRIES_BEFORE_ASIDE = 6

/** `from` to `to`; a failure `refused` says the system gave for an open file is got around where one is held, waited out where it may pass, and passed on otherwise. */
export async function renameOverOpen (names: OpenNames, from: string, to: string, refused: (error: unknown) => boolean): Promise<void> {
  const rename = async (source: string, target: string): Promise<void> => { await retryLimited(async () => { await names.rename(source, target) }) }
  /** The refusal of `run`, for an open file; undefined once it is done. Any other failure is thrown. */
  const refusalOf = async (run: () => Promise<void>): Promise<{ readonly error: unknown } | undefined> => {
    try {
      await run()
      return undefined
    } catch (error) {
      if (!refused(error)) throw error
      return { error }
    }
  }
  const plainly = async (): Promise<void> => { await rename(from, to) }
  /** The file at `to` is out of the way for the rename, and back at its name where that fails. */
  const pastTarget = async (): Promise<void> => {
    const aside = asideOf(to)
    try {
      await rename(to, aside)
    } catch (error) {
      if (refused(error) || await names.stat(to) !== undefined) throw error
      // Whoever had it open removed it.
      await rename(from, to)
      return
    }
    try {
      await rename(from, to)
    } catch (error) {
      await putBack(names, aside, to)
      throw error
    }
    // The rename is made: a file that cannot be removed stays beside it.
    await retryLimited(async () => { await names.rm(aside) }).catch(() => {})
  }

  let refusal = await refusalOf(plainly)
  for (let tried = 0; refusal !== undefined; tried++) {
    const inTheWay = names.holds(to) || (tried >= TRIES_BEFORE_ASIDE && (await names.stat(to).catch(() => undefined))?.isFile === true)
    if (inTheWay) refusal = await refusalOf(async () => { await (names.without?.(to, pastTarget) ?? pastTarget()) })
    else if (await names.giveBackIn(from) || tried > 0) refusal = await refusalOf(plainly)
    // Windows alone refuses for what is open: elsewhere the refusal is the answer.
    if (refusal !== undefined && !(onWindows() && isHeld(refusal.error) && await heldAWhile(tried))) throw refusal.error
  }
}

/**
 * The file moved aside goes back to its name, over several tries, and never over what is there by now. Where the system
 * refuses every try it stays whole under the name it was moved to.
 */
async function putBack (names: OpenNames, aside: string, to: string): Promise<void> {
  for (const wait of [0, ...LIMIT_RETRY_DELAYS_MS]) {
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    try {
      if (await names.stat(to) !== undefined) return
      await names.rename(aside, to)
      return
    } catch {}
  }
}

export interface OpenNamesSync {
  readonly rename: (from: string, to: string) => void
  readonly rm: (path: string) => void
  /** What is at `path`, undefined where nothing is; throws where that cannot be told. */
  readonly stat: (path: string) => { readonly isFile: boolean } | undefined
  readonly holds: (path: string) => boolean
  /** Blocks, or spins, for so many milliseconds. */
  readonly pause: (ms: number) => void
}

/**
 * `renameOverOpen` for a caller that blocks. The open files of a folder cannot be given back, so the refusal of a folder that
 * holds one stands.
 */
export function renameOverOpenSync (names: OpenNamesSync, from: string, to: string, refused: (error: unknown) => boolean): void {
  const refusalOf = (run: () => void): { readonly error: unknown } | undefined => {
    try {
      run()
      return undefined
    } catch (error) {
      if (!refused(error)) throw error
      return { error }
    }
  }
  const pastTarget = (): void => {
    const aside = asideOf(to)
    try {
      names.rename(to, aside)
    } catch (error) {
      if (refused(error) || names.stat(to) !== undefined) throw error
      names.rename(from, to)
      return
    }
    try {
      names.rename(from, to)
    } catch (again) {
      // Never over what is there by now: the file stays whole under the name it was moved to.
      try { if (names.stat(to) === undefined) names.rename(aside, to) } catch {}
      throw again
    }
    try { names.rm(aside) } catch {}
  }
  const isFile = (): boolean => { try { return names.stat(to)?.isFile === true } catch { return false } }

  let refusal = refusalOf(() => { names.rename(from, to) })
  for (let tried = 0; refusal !== undefined; tried++) {
    if (names.holds(to) || (tried >= TRIES_BEFORE_ASIDE && isFile())) refusal = refusalOf(pastTarget)
    else if (tried > 0) refusal = refusalOf(() => { names.rename(from, to) })
    if (refusal !== undefined && !(onWindows() && isHeld(refusal.error) && heldAWhileSync(tried, names.pause))) throw refusal.error
  }
}
