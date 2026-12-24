// Where each open file of the family was opened, which `/proc/<pid>/fd/N` reads back.

import type { OpenFile } from '../../types.js'

const paths = new WeakMap<OpenFile, string>()

export function noteOpenedAt (open: OpenFile, path: string): void {
  if (!paths.has(open)) paths.set(open, path)
}

/** The path as `readlink` answers it, with ` (deleted)` once the file has no name; undefined for what has no path. */
export function openedPath (open: OpenFile): string | undefined {
  const path = paths.get(open)
  if (path === undefined) return undefined
  const node = (open as { readonly node?: { readonly key?: string | undefined, readonly nlink?: number } }).node
  const gone = node !== undefined && ('nlink' in node ? node.nlink === 0 : node.key === undefined)
  return gone ? `${path} (deleted)` : path
}
