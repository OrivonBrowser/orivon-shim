// `/dev/null` and its neighbours. `/dev/stdin`, `/dev/fd/N` and the terminal are not here: opening one opens the
// descriptor itself (open.ts).

import { inodeFor } from '../../../wasi/fds.js'
import { fail } from './errno.js'
import { Filetypes, type FullFilestat } from './filestat.js'
import type { DeviceName } from './places.js'
import { Positioned } from './positioned.js'

/** The most random bytes one `getRandomValues` answers. */
const RANDOM_CHUNK = 65536

export function deviceStat (path: string): FullFilestat {
  return { ino: inodeFor(path), filetype: Filetypes.CHARACTER_DEVICE, size: 0n, mtimNs: 0n }
}

function randomBytes (length: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let at = 0; at < length; at += RANDOM_CHUNK) crypto.getRandomValues(out.subarray(at, at + RANDOM_CHUNK))
  return out
}

export class DeviceFile extends Positioned {
  readonly kind = 'device'
  readonly filetype = Filetypes.CHARACTER_DEVICE
  readonly #name: DeviceName

  constructor (name: DeviceName, flags: number, rightsBase: bigint) {
    super(flags, rightsBase)
    this.#name = name
  }

  protected async fetch (_offset: number, max: number): Promise<Uint8Array> {
    if (this.#name === 'null') return new Uint8Array()
    return this.#name === 'random' || this.#name === 'urandom' ? randomBytes(max) : new Uint8Array(max)
  }

  protected async store (_offset: number, data: Uint8Array): Promise<{ written: number, end: number }> {
    if (this.#name === 'full') fail('ENOSPC')
    return { written: data.length, end: 0 }
  }

  override async seek (_offset: bigint, whence: number): Promise<number> {
    if (whence < 0 || whence > 2) fail('EINVAL')
    return 0
  }

  async size (): Promise<number> { return 0 }
  async setSize (): Promise<never> { fail('EINVAL') }
  async sync (): Promise<never> { fail('EINVAL') }
  async stat (): Promise<FullFilestat> { return deviceStat(`/dev/${this.#name}`) }
  release (): void {}
}
