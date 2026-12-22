// A regular file of the site, open: an orivon.fs handle, read and written at explicit positions. The handle goes on
// working after the file is renamed or removed, as a descriptor does.

import type { FileHandle, FileStat } from '../../../../contracts/handles.js'
import { Fdflags, SYNC_FDFLAGS } from '../../../wasi/preview1/flags.js'
import { msToNs } from '../../../wasi/time.js'
import type { Call } from '../types.js'
import { fail } from './errno.js'
import { FILES_DEVICE, Filetypes, type FullFilestat } from './filestat.js'
import { ask } from './host.js'
import { type Node, timesOf } from './nodes.js'
import { Positioned } from './positioned.js'

export function fileStatOf (node: Node | undefined, ino: bigint, stat: FileStat, nlink = 1n): FullFilestat {
  const times = timesOf(node, stat)
  return { dev: FILES_DEVICE, ino, filetype: Filetypes.REGULAR_FILE, nlink, size: BigInt(stat.size), ...times, mtimNs: times.mtimNs }
}

export class RegularFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  readonly node: Node
  readonly #handle: FileHandle
  /** What opening saw, which answers the `fstat` that follows it, until the kernel changes the file. */
  #seen: { readonly stat: FileStat, readonly changes: number } | undefined

  constructor (handle: FileHandle, node: Node, flags: number, rightsBase: bigint, seen?: FileStat) {
    super(flags, rightsBase)
    this.#handle = handle
    this.node = node
    this.#seen = seen === undefined ? undefined : { stat: seen, changes: node.changes }
  }

  protected async fetch (offset: number, max: number): Promise<Uint8Array> {
    return await ask(async () => await this.#handle.read({ position: offset, length: max }))
  }

  protected async store (offset: number, data: Uint8Array, append: boolean): Promise<{ written: number, end: number }> {
    if (!append) return await this.#put(offset, data)
    const result = this.node.turn.then(async () => await this.#put((await this.current()).size, data))
    this.node.turn = result.catch(() => {})
    return await result
  }

  async #put (offset: number, data: Uint8Array): Promise<{ written: number, end: number }> {
    if (offset + data.length > Number.MAX_SAFE_INTEGER) fail('EFBIG')
    this.node.changes++
    let written = 0
    while (written < data.length) {
      const wrote = await ask(async () => await this.#handle.write({ position: offset + written, data: data.subarray(written) }))
      if (wrote <= 0) break
      written += wrote
    }
    if (written === 0) fail('EIO')
    if ((this.flags & (SYNC_FDFLAGS | Fdflags.DSYNC)) !== 0) await this.sync()
    return { written, end: offset + written }
  }

  async #hostStat (): Promise<FileStat> {
    const seen = this.#seen
    this.#seen = undefined
    return seen !== undefined && seen.changes === this.node.changes ? seen.stat : await this.current()
  }

  async size (): Promise<number> {
    return (await this.#hostStat()).size
  }

  async stat (_call?: Call): Promise<FullFilestat> {
    return fileStatOf(this.node, this.node.ino, await this.#hostStat(), this.node.key === undefined ? 0n : 1n)
  }

  async setSize (length: number): Promise<void> {
    this.node.changes++
    await ask(async () => { await this.#handle.truncate(length) })
  }

  async sync (): Promise<void> {
    await ask(async () => { await this.#handle.sync() })
  }

  async release (): Promise<void> {
    await this.#handle.close()
  }

  /** The host's own stat, as the file is now. */
  async current (): Promise<FileStat> {
    return await ask(async () => await this.#handle.stat())
  }
}

/** Bytes that are only read: the running program's own module behind `/proc/self/exe`. */
export class BytesFile extends Positioned {
  readonly kind = 'file'
  readonly filetype = Filetypes.REGULAR_FILE
  readonly #bytes: Uint8Array
  readonly #ino: bigint

  constructor (bytes: Uint8Array, ino: bigint, flags: number, rightsBase: bigint) {
    super(flags, rightsBase)
    this.#bytes = bytes
    this.#ino = ino
  }

  protected async fetch (offset: number, max: number): Promise<Uint8Array> {
    return this.#bytes.slice(offset, offset + max)
  }

  protected async store (): Promise<never> {
    fail('EBADF')
  }

  async size (): Promise<number> { return this.#bytes.length }
  async setSize (): Promise<never> { fail('EINVAL') }
  async sync (): Promise<void> {}
  release (): void {}

  async stat (): Promise<FullFilestat> {
    const zero = msToNs(0)
    return { dev: FILES_DEVICE, ino: this.#ino, filetype: this.filetype, size: BigInt(this.#bytes.length), mtimNs: zero }
  }
}
