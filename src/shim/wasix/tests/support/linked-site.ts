// The site of a test: with `on`, one that has a hard link and a symbolic link, neither of them where the test works, so that its calls go
// through the store of links (../../../fs/link-lock.ts).

import type { StoreFs } from '../../../fs/link-store.js'
import { makeDirectory, makeHardLink, makeSymlink } from '../../kernel/vfs/names.js'
import type { Vfs } from '../../kernel/vfs/vfs.js'

export const linkedSite = { on: false }

const FOLDER = 'linked-elsewhere'

/** Whether a name in the site's root is the store's, or of the links made here. */
export const isOfLinks = (name: string): boolean => name.startsWith('.orivon') || name.startsWith(FOLDER)

export async function linkElsewhere (vfs: Vfs, fs: StoreFs): Promise<void> {
  if (!linkedSite.on) return
  await makeDirectory(vfs, undefined, '/', FOLDER)
  await fs.writeFile(`${FOLDER}/first`, new TextEncoder().encode('linked'))
  await makeHardLink(vfs, undefined, '/', `${FOLDER}/first`, false, '/', `${FOLDER}/second`)
  await makeSymlink(vfs, undefined, 'first', '/', `${FOLDER}/symbolic`)
}
