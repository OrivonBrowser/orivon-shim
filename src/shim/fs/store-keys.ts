// The names the store's files (link-store.ts) are known by: a path's key from the app's root, and the file that holds its
// record of times and mode, `m` before the hex of the same hash a link entry has. An older shim reads no `m` file.

import { normalize } from 'path/posix'
import { entryNameFor } from './link-entry-name.js'

/** `confined` as the store names it: no `./`, no trailing slash, and not the root. */
export function keyOf (confined: string): string {
  return normalize(confined).replace(/^\.\//, '').replace(/(.)\/+$/, '$1')
}

export function recordNameFor (key: string): string {
  return `m${entryNameFor(key)}`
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
