// A descriptor that only names something (O_PATH): `fstat`, the `*at` calls and `fchdir` take it, and nothing reads or
// writes through it.

import type { Call, OpenFile, Readiness } from '../types.js'
import { DirectoryFile } from './directory.js'
import { fail } from './errno.js'
import type { FullFilestat } from './filestat.js'

const READY: Readiness = { readable: true, writable: true, hangup: false, error: 0, available: 0, inputEdge: 0, outputEdge: 0 }

export class PathFile implements OpenFile {
  readonly kind = 'file'
  readonly pathOnly = true
  readonly filetype: number
  flags = 0
  readonly rights = { base: 0n, inheriting: 0n }
  readonly #describe: (call: Call) => Promise<FullFilestat>

  /** Where it leads, when what it names is a link: `readlinkat` with an empty path reads it. */
  readonly target: ((call: Call) => Promise<string>) | undefined

  constructor (filetype: number, describe: (call: Call) => Promise<FullFilestat>, target?: (call: Call) => Promise<string>) {
    this.filetype = filetype
    this.#describe = describe
    this.target = target
  }

  readiness (): Readiness { return READY }
  onChange (): () => void { return () => {} }
  async read (): Promise<never> { fail('EBADF') }
  async write (): Promise<never> { fail('EBADF') }
  async stat (call: Call): Promise<FullFilestat> { return await this.#describe(call) }
  release (): void {}
}

export class PathDirectory extends DirectoryFile {
  readonly pathOnly = true
  override async read (): Promise<never> { fail('EBADF') }
  override async write (): Promise<never> { fail('EBADF') }
}

/** The descriptor's object for a call that works on what it holds: one opened with O_PATH only names, so it is EBADF. */
export function openedFile (call: Call, fd: number): OpenFile {
  const { file } = call.fds.need(fd)
  return file instanceof PathFile || file instanceof PathDirectory ? fail('EBADF') : file
}
