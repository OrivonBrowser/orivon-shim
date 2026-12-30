// `/dev/null` and its neighbours. `/dev/stdin` and its two neighbours are links into `/proc/self/fd` (places.ts), and
// `/dev/tty` opens the terminal (open.ts).

import type { Call } from '../types.js'
import { USER } from '../../../user.js'
import { inodeFor } from '../../../wasi/fds.js'
import { fail } from './errno.js'
import { Filetypes, type FullFilestat } from './filestat.js'
import type { DeviceName } from './places.js'
import { Positioned } from './positioned.js'

/** The most random bytes one `getRandomValues` answers. */
const RANDOM_CHUNK = 65536

/** Debian's and Ubuntu's `tty`, the group `devpts` gives a new terminal. */
const TTY_GROUP = 5
/** Linux's major and minor numbers of the devices a program may ask about. */
const NUMBERS: Readonly<Record<string, readonly [number, number]>> = {
  null: [1, 3], zero: [1, 5], full: [1, 7], random: [1, 8], urandom: [1, 9], tty: [5, 0], ptmx: [5, 2]
}
const DEVICES_DEVICE = 101n

export function deviceStat (path: string): FullFilestat {
  const [major, minor] = NUMBERS[path.slice(path.lastIndexOf('/') + 1)] ?? [136, Number(path.slice(path.lastIndexOf('/') + 1)) || 0]
  return {
    dev: DEVICES_DEVICE, ino: inodeFor(path), filetype: Filetypes.CHARACTER_DEVICE, size: 0n, mtimNs: 0n,
    // A pseudo terminal's end belongs to whoever opened it and is in the group tty, which may write: a server that finds another
    // owner or group gives it that one first, and gives up where it may not.
    mode: major === 136 ? 0o620 : 0o666, uid: major === 136 ? USER.uid : 0, ...(major === 136 ? { gid: TTY_GROUP } : {}), rdev: BigInt((major << 8) | minor)
  }
}

function randomBytes (length: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let at = 0; at < length; at += RANDOM_CHUNK) crypto.getRandomValues(out.subarray(at, at + RANDOM_CHUNK))
  return out
}

const RNDGETENTCNT = 0x80045200

export class DeviceFile extends Positioned {
  readonly kind = 'device'
  readonly filetype = Filetypes.CHARACTER_DEVICE
  readonly #name: DeviceName

  constructor (name: DeviceName, flags: number, rightsBase: bigint) {
    super(flags, rightsBase)
    this.#name = name
  }

  /** Whether epoll takes it, as Linux's `/dev/random` alone among these. */
  get pollable (): boolean { return this.#name === 'random' }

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

  /** `RNDGETENTCNT`: the pool of a current Linux always holds 256 bits. */
  ioctl (call: Call, request: number, argument: number): number | undefined {
    if (request !== RNDGETENTCNT || (this.#name !== 'random' && this.#name !== 'urandom')) return undefined
    call.memory.u32(argument, 256)
    return 0
  }

  async size (): Promise<number> { return 0 }
  async setSize (): Promise<never> { fail('EINVAL') }
  async sync (): Promise<never> { fail('EINVAL') }
  async stat (): Promise<FullFilestat> { return deviceStat(`/dev/${this.#name}`) }
  release (): void {}
}
