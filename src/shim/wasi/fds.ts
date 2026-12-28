// The program's descriptor table, and how a guest path relative to one of
// its directory descriptors becomes the confined path orivon.fs takes.

import { normalize } from 'path/posix'
import type { FileHandle } from '../../contracts/handles.js'
import type { Op, SyncFileHandle } from './effects.js'
import { Errno } from './errno.js'

/** What fd_fdstat_set_rights narrowed. Undefined until it did, when nothing is refused (preview1/rights.ts). */
export interface Rights {
  rights?: bigint
  inheriting?: bigint
}

export interface StdioEntry extends Rights {
  readonly kind: 'stdin' | 'stdout' | 'stderr'
}

export interface DirectoryEntry extends Rights {
  readonly kind: 'directory'
  /** Confined path: `.` is the app's files root. */
  readonly path: string
  /** Set on a preopen: the guest name fd_prestat_dir_name reports. */
  readonly preopenName?: string
  /** `..` above this directory stays in it. */
  readonly staysAtRoot?: boolean
  /** fd_readdir's snapshot, taken when a read starts at cookie 0. */
  listing?: readonly ListingEntry[]
}

export interface FileEntry extends Rights {
  readonly kind: 'file'
  readonly path: string
  /** A SyncFileHandle when the host runs a synchronous module over a SyncWasiFs. */
  readonly handle: FileHandle | SyncFileHandle
  readonly readable: boolean
  readonly writable: boolean
  /** preview1 fdflags; APPEND is the one that changes what a write does. */
  fdflags: number
  position: number
}

export type FdEntry = StdioEntry | DirectoryEntry | FileEntry

export interface ListingEntry {
  readonly name: string
  readonly filetype: number
  readonly ino: bigint
}

/** Thrown with the errno a path_* call returns. */
export class PathError extends Error {
  readonly errno: number

  constructor (errno: number) {
    super(`WASI path error ${errno}`)
    this.errno = errno
  }
}

export class FdTable {
  readonly #entries = new Map<number, FdEntry>()

  get (fd: number): FdEntry | undefined {
    return this.#entries.get(fd)
  }

  /** The lowest free descriptor, as POSIX allocates. */
  add (entry: FdEntry): number {
    let fd = 0
    while (this.#entries.has(fd)) fd++
    this.#entries.set(fd, entry)
    return fd
  }

  set (fd: number, entry: FdEntry): void {
    this.#entries.set(fd, entry)
  }

  remove (fd: number): FdEntry | undefined {
    const entry = this.#entries.get(fd)
    this.#entries.delete(fd)
    return entry
  }

  values (): IterableIterator<FdEntry> {
    return this.#entries.values()
  }
}

export interface ResolvedPath {
  readonly path: string
  /** `dir/` names a directory; a regular file there is ENOTDIR. */
  readonly trailingSlash: boolean
  /** The path is the directory the descriptor itself is, an entry of its parent and not of anything under it. */
  readonly isBase?: boolean
  /** A link at the end is the thing named, not what it leads to (O_NOFOLLOW, lstat). */
  readonly nofollow?: boolean
  /** Resolves the path again, for a link another realm made that this one has just learned of. */
  readonly again?: () => Op<ResolvedPath>
}

/**
 * Joins `guestPath` onto `dir`. A path that is absolute, or climbs above
 * `dir` itself (other than one that `staysAtRoot`), is NOTCAPABLE before any call: a directory descriptor is a
 * capability for what is under it, not for its parent. The broker still
 * confines every path (T1); this check only chooses the errno.
 */
export function resolveGuestPath (dir: Pick<DirectoryEntry, 'path' | 'staysAtRoot'> & { readonly kind?: 'directory' }, guestPath: string): ResolvedPath {
  if (guestPath.length === 0) throw new PathError(Errno.NOENT)
  if (guestPath.includes('\0')) throw new PathError(Errno.INVAL)
  if (guestPath.startsWith('/')) throw new PathError(Errno.NOTCAPABLE)
  const spelled = dir.staysAtRoot === true ? normalize(`/${guestPath}`).slice(1) || '.' : guestPath
  const relative = normalize(spelled).replace(/\/+$/, '') || '.'
  if (relative === '..' || relative.startsWith('../')) throw new PathError(Errno.NOTCAPABLE)
  const joined = dir.path === '.' ? relative : normalize(`${dir.path}/${relative}`).replace(/\/+$/, '')
  const path = joined === '' ? '.' : joined
  return { path, trailingSlash: guestPath.endsWith('/'), ...(path === dir.path ? { isBase: true } : {}) }
}

/**
 * orivon.fs has no inodes, so one is derived from the confined path: stable
 * for as long as the file keeps its name, which is what a program comparing
 * `stat` against `fstat` needs. FNV-1a, folded to 53 bits: a program that keeps
 * it signed (libarchive takes a negative one for none) or as a JavaScript
 * number gets it whole, as with the small numbers of a Linux file system.
 */
export function inodeFor (path: string): bigint {
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < path.length; i++) {
    hash ^= BigInt(path.charCodeAt(i))
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return (hash ^ (hash >> 53n)) & ((1n << 53n) - 1n)
}
