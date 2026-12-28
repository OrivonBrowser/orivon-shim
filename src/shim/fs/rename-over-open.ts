// Linux moves a file onto one that is open, and a folder with open files in it. Windows refuses both, so there the open file
// is moved out of the way and removed once its name is taken, and the folder's files are given back and opened again by
// their new names. Between the two moves of the first the name leads nowhere, which another program can see. Shared by
// `fs.rename` and `fs.renameSync` (open-moves.ts) and the WASI hosts (../wasix/kernel/vfs/names.ts).

import { LIMIT_RETRY_DELAYS_MS, retryLimited } from '../limit-retry.js'

export interface OpenNames {
  readonly rename: (from: string, to: string) => Promise<void>
  readonly rm: (path: string) => Promise<void>
  /** Whether anything is at `path`; rejects where that cannot be told. */
  readonly exists: (path: string) => Promise<boolean>
  /** Whether the file at `path` is held open here. */
  readonly holds: (path: string) => boolean
  /** Gives back every file held open inside `folder`, to be opened again later. False when there was none. */
  readonly giveBackIn: (folder: string) => Promise<boolean>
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

/** `from` to `to`; a failure `refused` says the system gave for an open file is got around where one is held, and passed on otherwise. */
export async function renameOverOpen (names: OpenNames, from: string, to: string, refused: (error: unknown) => boolean): Promise<void> {
  const rename = async (source: string, target: string): Promise<void> => { await retryLimited(async () => { await names.rename(source, target) }) }
  try {
    await rename(from, to)
  } catch (error) {
    if (!refused(error)) throw error
    if (names.holds(to)) {
      const aside = asideOf(to)
      await rename(to, aside)
      try {
        await rename(from, to)
      } catch (again) {
        await putBack(names, aside, to)
        throw again
      }
      // The rename is made: a file that cannot be removed stays beside it.
      await retryLimited(async () => { await names.rm(aside) }).catch(() => {})
    } else if (await names.giveBackIn(from)) await rename(from, to)
    else throw error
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
      if (await names.exists(to)) return
      await names.rename(aside, to)
      return
    } catch {}
  }
}

export interface OpenNamesSync {
  readonly rename: (from: string, to: string) => void
  readonly rm: (path: string) => void
  /** Whether anything is at `path`; throws where that cannot be told. */
  readonly exists: (path: string) => boolean
  readonly holds: (path: string) => boolean
}

/**
 * `renameOverOpen` for a caller that cannot wait. An open file in the way is moved aside; the open files of a folder cannot
 * be given back, so the refusal of a folder that holds one stands.
 */
export function renameOverOpenSync (names: OpenNamesSync, from: string, to: string, refused: (error: unknown) => boolean): void {
  try {
    names.rename(from, to)
    return
  } catch (error) {
    if (!refused(error) || !names.holds(to)) throw error
  }
  const aside = asideOf(to)
  names.rename(to, aside)
  try {
    names.rename(from, to)
  } catch (again) {
    // Never over what is there by now: the file stays whole under the name it was moved to.
    try { if (!names.exists(to)) names.rename(aside, to) } catch {}
    throw again
  }
  try { names.rm(aside) } catch {}
}
