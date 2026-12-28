// Where each open file of the family was opened, which `/proc/<pid>/fd/N` reads back.

import type { OpenFile } from '../../types.js'

/** A name in a store, which a rename changes: `key` as it was at the open, and `now` the file events' path, `root` then key. */
export interface Followed {
  readonly root: string
  readonly key: string
  readonly now: () => string
}

const paths = new WeakMap<OpenFile, { readonly path: string, readonly followed: Followed | undefined }>()

export function noteOpenedAt (open: OpenFile, path: string, followed?: Followed): void {
  if (!paths.has(open)) paths.set(open, { path, followed })
}

/** Another open file of the same file, as `open` of `/proc/self/fd/N` makes. */
export function noteReopened (again: OpenFile, open: OpenFile): void {
  const noted = paths.get(open)
  if (noted !== undefined) paths.set(again, noted)
}

function presentPath ({ path, followed }: { readonly path: string, readonly followed: Followed | undefined }): string {
  if (followed === undefined || !path.endsWith(followed.key)) return path
  return `${path.slice(0, path.length - followed.key.length)}${followed.now().slice(followed.root.length)}`
}

/** The path as `readlink` answers it, with ` (deleted)` once the file has no name; undefined for what has no path. */
export function openedPath (open: OpenFile): string | undefined {
  const noted = paths.get(open)
  if (noted === undefined) return undefined
  const path = presentPath(noted)
  const node = (open as { readonly node?: { readonly key?: string | undefined, readonly nlink?: number } }).node
  const gone = node !== undefined && ('nlink' in node ? node.nlink === 0 : node.key === undefined)
  return gone ? `${path} (deleted)` : path
}
