// What the two interfaces of a device have in common: each open file has a queue of its own, which holds whole records and
// drops the oldest when a program does not read. Once the device is gone it ends with ENODEV, after what was reported before:
// the release of a button that was held as it went is the last of that. (Linux drops what is unread then.)

import { E, fail } from '../errno.js'
import type { Call, Readiness } from '../types.js'
import { IDLE, KernelFile, NONBLOCK, RIGHT } from '../waiting/open-file.js'
import { Filetype } from '../../../wasi/memory.js'
import type { Change, DeviceState } from './state.js'

/** The most records an open file holds unread: past it the oldest go, and the program is told. */
export const QUEUE_MOST = 1024

export interface Opener {
  opened (file: DeviceReader): void
  closed (file: DeviceReader): void
}

export abstract class DeviceReader extends KernelFile {
  readonly kind = 'device' as const
  readonly filetype = Filetype.CHARACTER_DEVICE
  protected queue: Uint8Array[] = []
  #edge = 0
  #gone = false

  constructor (protected readonly device: DeviceState, private readonly opener: Opener, flags: number) {
    super(RIGHT.FD_READ | RIGHT.FD_WRITE | RIGHT.POLL | RIGHT.FDSTAT_SET_FLAGS, flags & NONBLOCK)
    opener.opened(this)
  }

  get gone (): boolean { return this.#gone }

  /** The size of one record, which a read never splits. */
  protected abstract readonly record: number

  abstract report (changes: readonly Change[]): void

  /** Once gone it takes no more: a device that comes back at the path is another. */
  protected push (records: Uint8Array[]): void {
    if (this.#gone || records.length === 0) return
    this.queue.push(...records)
    this.overflowed()
    this.#edge++
    this.changed()
  }

  protected overflowed (): void {
    if (this.queue.length > QUEUE_MOST) this.queue.splice(0, this.queue.length - QUEUE_MOST)
  }

  unplug (): void {
    this.#gone = true
    this.#edge++
    this.changed()
  }

  readiness (): Readiness {
    if (this.#gone) return { ...IDLE, readable: true, hangup: true, error: E.NODEV, inputEdge: this.#edge }
    const available = this.queue.length * this.record
    return { ...IDLE, readable: available > 0, writable: true, available, inputEdge: this.#edge }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    if (max < this.record) throw fail(E.INVAL)
    return await call.wait([this], () => {
      if (this.queue.length === 0) {
        if (this.#gone) throw fail(E.NODEV)
        if (this.nonBlocking) throw fail(E.AGAIN)
        return undefined
      }
      const taken = this.queue.splice(0, Math.floor(max / this.record))
      const bytes = new Uint8Array(taken.length * this.record)
      taken.forEach((one, index) => { bytes.set(one, index * this.record) })
      return bytes
    }) as Uint8Array
  }

  override release (): void { this.opener.closed(this) }
}

/** `_IOC`'s parts: the letter, the number, and the size of what the argument points at. */
export const ioctlOf = (request: number): { type: string, nr: number, size: number, direction: number } => ({
  type: String.fromCharCode((request >>> 8) & 0xff), nr: request & 0xff, size: (request >>> 16) & 0x3fff, direction: request >>> 30
})

/** Writes `bytes` where the request's argument points, as much as it has room for, and answers how much. */
export function give (call: Call, argument: number, size: number, bytes: Uint8Array): number {
  const length = Math.min(size, bytes.length)
  call.memory.bytes(argument, length).set(bytes.subarray(0, length))
  return length
}

export function bitmap (codes: Iterable<number>, most: number): Uint8Array {
  // Linux counts in longs, which are four bytes here.
  const bytes = new Uint8Array(Math.ceil((most + 1) / 32) * 4)
  for (const code of codes) bytes[code >> 3] = (bytes[code >> 3] as number) | (1 << (code & 7))
  return bytes
}

export const text = (value: string): Uint8Array => new TextEncoder().encode(`${value}\0`)
