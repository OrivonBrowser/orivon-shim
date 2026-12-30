// What a program opens or removes while somebody else has it open: another program of the site, or one that looks at every new file. Windows
// refuses the call for as long as that lasts, and Linux never does, so the call is made again (../../../fs/while-held.ts).

import type { FileStat } from '../../../../contracts/handles.js'
import { heldAWhile, isHeld, tellHeld, TRIES_IN_A_SECOND } from '../../../fs/while-held.js'
import type { WasiFs } from '../../../wasi/context.js'
import { isPickedPath } from '../picked/place.js'
import { onWindows } from './system.js'

type Looks = Pick<WasiFs, 'stat'>

/** `run`, which opens, makes or removes what is at `path`, made again while that is held. */
export async function pastHeld<T> (fs: Looks, path: string, run: () => Promise<T>, folder = false): Promise<T> {
  const began = performance.now()
  for (let tried = 0, long = false; ; tried++) {
    try {
      const answer = await run()
      tellHeld(path, tried, began, true)
      return answer
    } catch (error) {
      if (!onWindows() || !isHeld(error) || isPickedPath(path)) throw error
      if (!folder && (tried === 0 || tried === TRIES_IN_A_SECOND)) {
        const stat: (FileStat & { readonly mode?: number }) | undefined = await fs.stat(path).catch(() => undefined)
        // The system refuses a folder, and a file nobody may write, whoever has it open.
        if (tried === 0 && stat !== undefined && (stat.isDirectory || ((stat.mode ?? 0o200) & 0o200) === 0)) throw error
        // What is refused for a file somebody has open passes.
        long = stat?.isFile === true && tried > 0
      }
      if (await heldAWhile(tried, long)) continue
      tellHeld(path, tried, began, false)
      throw error
    }
  }
}

/** `fs` with those waits. It is put over the names of links (../../../fs/named-fs.ts), so that none is made with the token of their store in hand. */
export const waitingForHeld = (fs: WasiFs): WasiFs => ({
  ...fs,
  open: (path, flags) => pastHeld(fs, path, () => fs.open(path, flags)),
  rm: (path, options) => pastHeld(fs, path, () => fs.rm(path, options), options?.recursive === true)
})
