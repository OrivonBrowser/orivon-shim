// Linux moves a file onto one that is open, and a folder with open files in it. Windows refuses both, so there the open file
// is moved out of the way and removed once its name is taken, and the folder's files are given back and opened again by
// their new names. Between the two moves of the first the name leads nowhere, which another program can see. Shared by
// `fs.rename` and `fs.renameSync` (open-moves.ts) and the WASI hosts (../wasix/kernel/vfs/names.ts).
//
// What is in the way may be open where nobody here can tell: in another realm of the site or another program, or in a handle
// that is just being opened or closed. Such a refusal passes, so the rename is made again for a while (while-held.ts); a
// file that stays open is then moved aside like one of our own. What refuses even that is waited for: half a minute where a file is
// moved to a file's name or to a free one, a second where a folder is in it, whose refusal may be the answer.

import { onWindows } from './host-system.js'
import { heldAWhile, heldAWhileSync, isHeld, tellHeld, TRIES_IN_A_SECOND } from './while-held.js'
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
  /**
   * Runs what leaves `path` with nothing at it for a moment, which whoever can be told of waits for before opening it. The first tries after a
   * refusal are made so too: who opens the name again and again would have it at each of them.
   */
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

  const began = performance.now()
  const tell = (done: boolean): void => { tellHeld(`rename ${from} to ${to}`, tried, began, done) }
  const isFile = async (path: string, orNone?: boolean): Promise<boolean | undefined> => await names.stat(path).then((stat) => stat?.isFile ?? orNone, () => false)
  let ofFiles: boolean | undefined
  let tried = 0
  let refusal = await refusalOf(plainly)
  const again = async (): Promise<void> => {
    const inTheWay = names.holds(to) || (tried >= TRIES_BEFORE_ASIDE && await isFile(to) === true)
    if (inTheWay) refusal = await refusalOf(pastTarget)
    else if (await names.giveBackIn(from) || tried > 0) refusal = await refusalOf(plainly)
  }
  /** Windows alone refuses for what is open: elsewhere the refusal is the answer. */
  const pause = async (): Promise<void> => {
    if (refusal === undefined) return
    if (tried === TRIES_IN_A_SECOND) ofFiles = await isFile(from) && await isFile(to, true)
    if (!(onWindows() && isHeld(refusal.error) && await heldAWhile(tried, ofFiles))) {
      tell(false)
      throw refusal.error
    }
    tried++
  }
  const alone = names.without ?? (async (_path, run) => { await run() })
  if (refusal !== undefined) await alone(to, async () => { while (refusal !== undefined && tried <= TRIES_BEFORE_ASIDE) { await again(); await pause() } })
  // Whoever has it still may have it for long: others find the name between two tries.
  while (refusal !== undefined) { await alone(to, again); await pause() }
  tell(true)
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
