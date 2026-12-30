// An open made file. Its text is written when the first byte is read, and again each time it is read from the start, so
// that `lseek(0)` and `read` see how things are now, as under Linux.

import { inodeFor } from '../../../../wasi/fds.js'
import { Filetypes, type FullFilestat } from '../filestat.js'
import { fail } from '../errno.js'
import { Positioned } from '../positioned.js'
import type { Asker, MadeFileNode } from './node.js'
import { bytesOfText } from '../../../../fs/name-bytes.js'

/** The device numbers `stat` answers for what is made: `/proc`, `/sys` and the rest. */
export const PROC_DEVICE = 4n
export const SYS_DEVICE = 5n
export const ROOT_DEVICE = 1n

export const deviceOf = (path: string): bigint =>
  path === '/proc' || path.startsWith('/proc/') ? PROC_DEVICE : path === '/sys' || path.startsWith('/sys/') ? SYS_DEVICE : ROOT_DEVICE

/** What `stat` says of a made file whose size is not read: nothing under `/proc`, and a page under `/sys`, as Linux. */
export const unreadSize = (path: string): number => path.startsWith('/sys/') ? 4096 : 0

export const bytesOf = (content: string | Uint8Array): Uint8Array => typeof content === 'string' ? bytesOfText(content) : content

export function madeStat (path: string, filetype: number, size = 0): FullFilestat {
  return { dev: deviceOf(path), ino: inodeFor(path), filetype, size: BigInt(size), mtimNs: BigInt(Math.floor(Date.now() / 1000)) * 1_000_000_000n }
}

export class MadeFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  readonly #node: MadeFileNode
  readonly #asker: Asker
  readonly #path: string
  #text: Uint8Array | undefined
  #parts: ReturnType<NonNullable<MadeFileNode['open']>> | undefined

  constructor (node: MadeFileNode, asker: Asker, path: string, flags: number, rightsBase: bigint) {
    super(flags, rightsBase)
    this.#node = node
    this.#asker = asker
    this.#path = path
    this.#parts = node.open?.()
  }

  async #read (): Promise<Uint8Array> {
    return bytesOf(await this.#node.read(this.#asker))
  }

  protected async fetch (offset: number, max: number): Promise<Uint8Array> {
    if (this.#parts !== undefined) return await this.#parts.read(offset, max)
    if (offset === 0 || this.#text === undefined) this.#text = await this.#read()
    return this.#text.slice(offset, offset + max)
  }

  protected async store (_offset: number, data: Uint8Array): Promise<{ written: number, end: number }> {
    const write = this.#node.write ?? fail('EACCES')
    write(this.#asker, data)
    this.#text = undefined
    return { written: data.length, end: 0 }
  }

  async size (): Promise<number> {
    const { about, sized } = this.#node
    return about?.size !== undefined ? Number(about.size) : sized === true ? (await this.#read()).length : unreadSize(this.#path)
  }

  /** A shell's `>` empties before it writes, which changes nothing here. */
  async setSize (): Promise<void> { if (this.#node.write === undefined) fail('EINVAL') }
  async sync (): Promise<void> {}
  async stat (): Promise<FullFilestat> { return { ...madeStat(this.#path, Filetypes.REGULAR_FILE, await this.size()), ...this.#node.about } }
  release (): void {
    this.#parts?.close()
    this.#parts = undefined
  }
}
