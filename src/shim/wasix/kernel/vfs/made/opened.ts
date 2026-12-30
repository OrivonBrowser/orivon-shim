// Where each open file of the family was opened, which `/proc/<pid>/fd/N` reads back, and which file each program was
// started from, which `/proc/<pid>/exe` does.

import type { OpenFile } from '../../types.js'

/** A name in a store, which a rename changes: `key` as it was at the open, and `now` the file events' path, `root` then key. */
export interface Followed {
  readonly root: string
  readonly key: string
  readonly now: () => string
}

/** What a store keeps of a file: that it has no name any more is said by its key, or by its count of names where it has one. */
interface Kept { readonly key?: string | undefined, readonly nlink?: number }

/** A file by the path it was reached at. */
export interface Origin {
  readonly path: string
  readonly followed?: Followed | undefined
  readonly node?: Kept | undefined
  /** The record of the bytes, where the name is one of several of theirs. */
  readonly bytes?: object | undefined
}

const paths = new WeakMap<OpenFile, Origin>()

const nodeOf = (open: OpenFile): Kept | undefined => (open as { readonly node?: Kept }).node

export function noteOpenedAt (open: OpenFile, path: string, followed?: Followed): void {
  if (!paths.has(open)) paths.set(open, { path, followed, node: nodeOf(open) })
}

/** The file `open` is open on, as a program started from it has it; undefined for what has no path. */
export const originOfOpen = (open: OpenFile): Origin | undefined => paths.get(open)

export function noteOrigin (open: OpenFile, origin: Origin): void { paths.set(open, origin) }

/** Another open file of the same file, as `open` of `/proc/self/fd/N` makes. */
export function noteReopened (again: OpenFile, open: OpenFile): void {
  const noted = paths.get(open)
  if (noted !== undefined) paths.set(again, noted)
}

/** Where the file is now, or was when it lost its name. */
export function presentPath ({ path, followed }: Origin): string {
  if (followed === undefined || !path.endsWith(followed.key)) return path
  return `${path.slice(0, path.length - followed.key.length)}${followed.now().slice(followed.root.length)}`
}

/** Whether the file has no name any more. */
export function isGone ({ node }: Origin): boolean {
  return node !== undefined && ('nlink' in node ? node.nlink === 0 : node.key === undefined)
}

/** The path as `readlink` answers it, with ` (deleted)` once the file has no name. */
export const shownPath = (origin: Origin): string => isGone(origin) ? `${presentPath(origin)} (deleted)` : presentPath(origin)

/** The same of an open file; undefined for what has no path. */
export function openedPath (open: OpenFile): string | undefined {
  const noted = paths.get(open)
  return noted === undefined ? undefined : shownPath(noted)
}
