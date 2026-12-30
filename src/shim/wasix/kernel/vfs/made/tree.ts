// The made files by path. `/proc` and `/sys` are all the host's; in `/etc`, `/usr`, `/var` and `/run` a file of the
// site always comes first, and what is here stands where the site has none.

import { withBrought } from './brought.js'
import { etcTree } from './etc.js'
import { procTree } from './proc/root.js'
import { sysTree } from './sys.js'
import { usrTree } from './usr.js'
import { folder, type Asker, type MadeDirectory, type MadeNode } from './node.js'

/** A walk goes through at most this many links of the tree. */
const MAX_THROUGH = 8

const empty = (): MadeDirectory => folder({})

const ROOT: MadeDirectory = folder({
  proc: () => procTree(),
  sys: () => sysTree(),
  etc: () => etcTree(),
  usr: () => usrTree(),
  var: () => folder({ run: empty, log: empty, tmp: empty, lib: empty, cache: empty }),
  run: empty
})

/** True where `path` (absolute, from `/`) is the host's alone. */
export const isHostOnly = (path: string): boolean => /^\/(?:proc|sys)(?:\/|$)/.test(path)

/** True where the host's file stands behind one of the site. */
export const hasFallback = (path: string): boolean => /^\/(?:etc|usr|var|run)(?:\/|$)/.test(path)

/** The node at `path`, its last part's link not followed; undefined where there is none. */
export async function findMade (asker: Asker, path: string): Promise<MadeNode | undefined> {
  return await withBrought(asker.kernel.options.brought, path, async () => await makeAt(asker, path))
}

async function makeAt (asker: Asker, path: string): Promise<MadeNode | undefined> {
  let node: MadeNode | undefined = ROOT
  let followed = 0
  for (const part of path.split('/')) {
    if (part === '') continue
    while (node?.kind === 'link') {
      if (++followed > MAX_THROUGH) return undefined
      node = node.through?.(asker)
    }
    if (node?.kind !== 'dir') return undefined
    node = await node.child(part, asker)
  }
  return node
}

/** The names in the folder at `path`, or none. */
export async function madeNames (asker: Asker, path: string): Promise<readonly string[]> {
  let node = await findMade(asker, path)
  while (node?.kind === 'link') node = node.through?.(asker)
  return node?.kind === 'dir' ? [...await node.list(asker)] : []
}
