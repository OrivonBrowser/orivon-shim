// Linux moves a file onto one that is open, and a folder with open files in it. Windows refuses both, so there the open file
// is moved out of the way and removed once its name is taken, and the folder's files are given back and opened again by
// their new names. Between the two moves of the first the name leads nowhere, which another program can see. Shared by
// `fs.rename` (open-moves.ts) and the WASI hosts (../wasix/kernel/vfs/names.ts).

export interface OpenNames {
  readonly rename: (from: string, to: string) => Promise<void>
  readonly rm: (path: string) => Promise<void>
  /** Whether the file at `path` is held open here. */
  readonly holds: (path: string) => boolean
  /** Gives back every file held open inside `folder`, to be opened again later. False when there was none. */
  readonly giveBackIn: (folder: string) => Promise<boolean>
}

/** `from` to `to`; a failure `refused` says the system gave for an open file is got around where one is held, and passed on otherwise. */
export async function renameOverOpen (names: OpenNames, from: string, to: string, refused: (error: unknown) => boolean): Promise<void> {
  try {
    await names.rename(from, to)
  } catch (error) {
    if (!refused(error)) throw error
    if (names.holds(to)) {
      const aside = `${to}.replaced-${crypto.randomUUID()}`
      await names.rename(to, aside)
      try {
        await names.rename(from, to)
      } catch (again) {
        await names.rename(aside, to)
        throw again
      }
      await names.rm(aside)
    } else if (await names.giveBackIn(from)) await names.rename(from, to)
    else throw error
  }
}
