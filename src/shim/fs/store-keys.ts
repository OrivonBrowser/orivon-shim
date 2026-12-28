// The names the store's files (link-store.ts) are known by: a path's key from the app's root, and the file that holds its
// record of times and mode, `m` before the hex of the same hash a link entry has. An older shim reads no `m` file.

import { normalize } from 'path/posix'
import { entryNameFor } from './link-entry-name.js'

/** `confined` as the store names it: no `./`, no trailing slash, and not the root. */
export function keyOf (confined: string): string {
  return normalize(confined).replace(/^\.\//, '').replace(/(.)\/+$/, '$1')
}

/** A removal asks the name of every record the realm holds, and the hash is slow: thousands of files would take minutes. */
const names = new Map<string, string>()
const NAMES_MOST = 1 << 17

export function recordNameFor (key: string): string {
  let name = names.get(key)
  if (name === undefined) {
    if (names.size >= NAMES_MOST) names.clear()
    names.set(key, name = `m${entryNameFor(key)}`)
  }
  return name
}

/** Whether `key` is `folder` or inside it. */
export function under (key: string, folder: string): boolean {
  return key === folder || key.startsWith(`${folder}/`)
}

/** The folder of the store, at the app's root. */
export const LINK_DIR = '.orivon-shim-links'

const DATA_PREFIX = `${LINK_DIR}/h`

/** The hidden file that holds the bytes of a hard link's names. */
export const dataKeyOf = (id: string): string => `${DATA_PREFIX}${id}`

/** The id of the group whose data file `identity` is, or `undefined`. */
export const dataIdOf = (identity: string): string | undefined => identity.startsWith(DATA_PREFIX) ? identity.slice(DATA_PREFIX.length) : undefined

/** What the link table (links.ts, which fills it in) says of the names of a data file, for notices.ts to tell watchers. */
export const hardNames: { of?: (identity: string) => readonly string[] } = {}

/** What a folder a removal moved out of the way is named by, in the store: nothing reads it again, so any realm may delete it. */
export const TRASH_NAME = 'gone-'
