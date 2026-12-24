// What a picked file or folder is to a program: a disk of its own, one for each pick, that holds bytes and names and no
// modes, owners, links or attributes, as a FAT disk or a mounted phone does. What it cannot do answers as Linux's `vfat`.

import { inodeFor } from '../../../wasi/fds.js'
import { pickOf } from '../../../worker/picked-client.js'
import { PICKED_KEY } from '../../../worker/picked-protocol.js'
import { FILES_DEVICE, type FullFilestat } from '../vfs/filestat.js'

export { isPickedPath, pickOf } from '../../../worker/picked-client.js'

/** A pick's own folder, or the list of them: nothing removes or moves it. */
export const isPickRoot = (key: string): boolean => key === PICKED_KEY || key === `${PICKED_KEY}/${pickOf(key) ?? ''}`

/** `stat` with the device of the pick `key` is in: `find -xdev`, `du -x` and `cp` see another disk. */
export function onItsDevice<T extends FullFilestat | undefined> (key: string | undefined, stat: T): T {
  const pick = key === undefined ? undefined : pickOf(key)
  return pick === undefined || stat === undefined ? stat : { ...stat, dev: FILES_DEVICE + 1n + (inodeFor(pick) & 0xffffn) }
}

/** `linux/magic.h`'s MSDOS_SUPER_MAGIC. */
export const PICKED_MAGIC = 0x4d44n
