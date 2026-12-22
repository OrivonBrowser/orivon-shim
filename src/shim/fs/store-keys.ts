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
