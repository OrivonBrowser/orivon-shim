// A folder, open: what a path is resolved against, and what `fd_readdir` lists.

import type { Call, OpenFile, Readiness } from '../types.js'
import { fail } from './errno.js'
import { FILES_DEVICE, Filetypes, type FullFilestat } from './filestat.js'

export interface ListingEntry {
  readonly name: string
  /** The entry's absolute path, or its parent's for `..`. */
  readonly path: string
  /** Known without looking: `.`, `..` and the folders that exist only here. */
  readonly filetype?: number | undefined
  /** The site's key of a file or folder whose kind the listing itself said, so that none is looked at for its number. */
  readonly stored?: string | undefined
}

export const DIRECTORY_RIGHTS = 0x1fffffffn

const READY: Readiness = { readable: true, writable: false, hangup: false, error: 0, available: 0, inputEdge: 0, outputEdge: 0 }

export class DirectoryFile implements OpenFile {
  readonly kind = 'directory'
  readonly filetype = Filetypes.DIRECTORY
  readonly rights = { base: DIRECTORY_RIGHTS, inheriting: DIRECTORY_RIGHTS }
  flags: number
  /** The folder's absolute path, rewritten when it is renamed; undefined once it is removed. */
  path: string | undefined
  /** `fd_readdir`'s snapshot, taken when a listing starts at cookie 0, so a change while it is read loses no name. */
  listing: readonly ListingEntry[] | undefined
  position = 0
  #last: FullFilestat | undefined
  readonly #owner: Set<DirectoryFile>
  readonly #describe: (path: string) => Promise<FullFilestat>

  constructor (path: string, flags: number, owner: Set<DirectoryFile>, describe: (path: string) => Promise<FullFilestat>) {
    this.path = path
    this.flags = flags
    this.#owner = owner
    this.#describe = describe
    owner.add(this)
  }

  /** The folder a path is resolved against. */
  base (): string {
    return this.path ?? fail('ENOENT')
  }

  readiness (): Readiness { return READY }
  onChange (): () => void { return () => {} }
  async read (): Promise<never> { fail('EISDIR') }
  /** As Wasmer words a write it has no right for. */
  async write (): Promise<never> { fail('EBADF') }
  /** An open folder is still there once removed, as on Linux: it has no name left, and answers what it last did. */
  async stat (_call?: Call): Promise<FullFilestat> {
    if (this.path !== undefined) return this.#last = await this.#describe(this.path)
    return { ...this.#last ?? { dev: FILES_DEVICE, ino: 0n, filetype: this.filetype, size: 0n, mtimNs: 0n }, nlink: 0n }
  }
  release (): void { this.#owner.delete(this) }
}
