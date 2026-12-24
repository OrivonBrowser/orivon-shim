// Control data as `msg_control` holds it: a row of `struct cmsghdr` (length, level, type: 12 bytes) each followed by its
// data, padded to four bytes. What a program sends is read into the fields below; what it receives is built from them.

import type { Call } from '../types.js'
import { fail } from './errnos.js'
import { SCM, SOL_SOCKET } from './linux-numbers.js'
import { E } from './errnos.js'
import { failWith } from './errnos.js'
import { IP, IP6, IPO, IPV6, UDP, UDPO } from './sockopt.js'

export interface Sent {
  /** Descriptor numbers passed with SCM_RIGHTS. */
  readonly fds: number[]
  credentials?: { pid: number, uid: number, gid: number }
  ttl?: number | undefined
  tos?: number
  segment?: number
}

/** The most descriptors one message carries, as Linux's SCM_MAX_FD. */
const MOST_FDS = 253
const HEADER = 12
const align = (n: number): number => (n + 3) & ~3

export function readControl (call: Call, ptr: number, length: number, unix: boolean): Sent {
  const sent: Sent = { fds: [] }
  if (ptr === 0 || length === 0) return sent
  if (length > 65_536) fail('NOBUFS')
  const bytes = call.memory.bytes(ptr, length).slice()
  const view = new DataView(bytes.buffer)
  for (let at = 0; at + HEADER <= length;) {
    const size = view.getUint32(at, true)
    if (size < HEADER || at + size > length) fail('INVAL')
    const level = view.getInt32(at + 4, true)
    const type = view.getInt32(at + 8, true)
    const data = at + HEADER
    const room = size - HEADER
    if (level === SOL_SOCKET) {
      if (unix && type === SCM.RIGHTS) {
        for (let i = 0; i + 4 <= room; i += 4) sent.fds.push(view.getInt32(data + i, true))
        if (sent.fds.length > MOST_FDS) fail('INVAL')
      } else if (unix && type === SCM.CREDENTIALS) {
        if (room < 12) fail('INVAL')
        sent.credentials = { pid: view.getInt32(data, true), uid: view.getInt32(data + 4, true), gid: view.getInt32(data + 8, true) }
      } else if (unix) fail('INVAL')
    } else if (!unix) {
      const value = (): number => room >= 4 ? view.getInt32(data, true) : room >= 1 ? bytes[data] as number : fail('INVAL')
      if (level === IP && type === IPO.TTL) sent.ttl = value() >= 1 && value() <= 255 ? value() : fail('INVAL')
      else if (level === IPV6 && type === IP6.HOPLIMIT) sent.ttl = value() === -1 ? undefined : value()
      else if (level === IP && type === IPO.TOS) sent.tos = value() & 0xff
      else if (level === IPV6 && type === IP6.TCLASS) sent.tos = value() === -1 ? 0 : value() & 0xff
      else if (level === UDP && type === UDPO.SEGMENT) sent.segment = room >= 2 ? view.getUint16(data, true) : fail('INVAL')
      // Which source address and card to use is the computer's to choose.
      else if (!(level === IP && type === IPO.PKTINFO) && !(level === IPV6 && type === IP6.PKTINFO)) fail('INVAL')
    } else failWith(E.INVAL as number)
    at += align(size)
  }
  return sent
}

/** Fills a program's control buffer in order; what does not fit is left out and marks it cut off. */
export class ControlWriter {
  used = 0
  truncated = false

  constructor (private readonly call: Call, private readonly ptr: number, private readonly room: number) {}

  /** The bytes of data that would fit in the next item, for one that may be cut (SCM_RIGHTS). */
  get dataRoom (): number { return Math.max(0, this.room - this.used - HEADER) }

  add (level: number, type: number, data: Uint8Array): void {
    if (this.ptr === 0 || this.room - this.used < HEADER) {
      this.truncated = true
      return
    }
    const size = Math.min(data.length, this.dataRoom)
    if (size < data.length) this.truncated = true
    const at = this.ptr + this.used
    this.call.memory.u32(at, HEADER + size)
    this.call.memory.u32(at + 4, level)
    this.call.memory.u32(at + 8, type)
    this.call.memory.bytes(at + HEADER, size).set(data.subarray(0, size))
    this.used += Math.min(align(HEADER + size), this.room - this.used)
  }
}

export const ints = (...values: number[]): Uint8Array => new Uint8Array(Int32Array.from(values).buffer)
