// Reads and seeks of the files the site ships, and of those the program made and the kernel keeps a copy of, answered by the
// thread itself (shared-reads.ts). Whatever is not plainly one of those, a bad pointer or an odd argument included, goes to
// the kernel, which knows how to refuse it.

import { Errno } from '../../../wasi/errno.js'
import type { Iovec } from '../../../wasi/memory.js'
import { COPY, positionOf, SharedReads } from '../../shared-reads.js'
import type { Guest, ImportFunction } from '../types.js'

const MOST_IOVECS = 1024
/** A position is one word. */
const MOST = 0xffffffff

type Answer = (...args: Array<number | bigint>) => number

/** Puts them in `table` before what is there, which has every call that is not theirs. */
export function readsOver (guest: Guest, table: Map<string, ImportFunction | object>): void {
  const { reads, files = [], copies } = guest.run
  if (reads === undefined || (files.length === 0 && copies === undefined)) return
  const open = new SharedReads(reads)
  // Without a length, so that it reaches as far as the memory has grown.
  const copied = copies === undefined ? undefined : new Uint8Array(copies)
  const otherwise = (name: 'fd_read' | 'fd_pread' | 'fd_seek'): Answer => table.get(name) as Answer | undefined ?? ((...args) => guest.call(name, ...args))
  const [read, readAt, seek] = [otherwise('fd_read'), otherwise('fd_pread'), otherwise('fd_seek')]
  const { memory } = guest

  /** The buffers and their total, or undefined where the kernel has to say what is wrong. */
  const buffers = (iovsPtr: number, count: number, resultPtr: number): { iovecs: Iovec[], total: number } | undefined => {
    if (iovsPtr === 0 || resultPtr === 0 || count < 0 || count > MOST_IOVECS) return undefined
    try {
      const iovecs = memory.iovecs(iovsPtr, count)
      let total = 0
      for (const { ptr, len } of iovecs) {
        if (ptr === 0 && len > 0) return undefined
        memory.bytes(ptr, len)
        total += len
      }
      memory.bytes(resultPtr, 8)
      return { iovecs, total }
    } catch (error) {
      if (error instanceof RangeError && !error.message.includes('call stack')) return undefined
      throw error
    }
  }
  /** The bytes of an open file: `length` of them from `start` on. */
  interface Bytes { readonly bytes: Uint8Array, readonly start: number, readonly length: number }
  const copy = ({ bytes, start }: Bytes, at: number, iovecs: readonly Iovec[], length: number): void => {
    const from = start + at
    let done = 0
    for (const { ptr, len } of iovecs) {
      if (done === length) break
      const part = Math.min(len, length - done)
      memory.bytes(ptr, part).set(bytes.subarray(from + done, from + done + part))
      done += part
    }
  }
  /** The file `fd` is, the place it has and where it is read next; undefined for the kernel's. */
  const fileAt = (fd: number): { file: Bytes, slot: number, now: bigint } | undefined => {
    const slot = open.slotOf(fd)
    if (slot < 0) return undefined
    const now = open.now(slot)
    const number = open.fileOf(slot)
    const shipped = files[number]
    const file = shipped !== undefined ? { bytes: shipped, start: 0, length: shipped.length } : number === COPY && copied !== undefined ? { bytes: copied, ...open.copyAt(slot) } : undefined
    // Looked at again: closed meanwhile, the place may be another file's by now.
    return file === undefined || open.slotOf(fd) !== slot || !open.held(slot, now) ? undefined : { file, slot, now }
  }

  const own = {
    fd_read: (fd: number, iovsPtr: number, count: number, readPtr: number): number => {
      const into = open.slotOf(fd) < 0 ? undefined : buffers(iovsPtr >>> 0, count, readPtr >>> 0)
      for (;;) {
        const at = into === undefined ? undefined : fileAt(fd)
        if (at === undefined || into === undefined) return read(fd, iovsPtr, count, readPtr)
        const from = positionOf(at.now)
        const length = Math.max(0, Math.min(into.total, at.file.length - from))
        // The bytes first: the place of a copy given back meanwhile, which moves no more, may hold another's by now.
        copy(at.file, from, into.iovecs, length)
        if (!open.move(at.slot, at.now, from + length)) continue
        memory.u32(readPtr >>> 0, length)
        guest.attend()
        return Errno.SUCCESS
      }
    },
    fd_pread: (fd: number, iovsPtr: number, count: number, offset: bigint, readPtr: number): number => {
      const at = fileAt(fd)
      const into = at === undefined || offset < 0n ? undefined : buffers(iovsPtr >>> 0, count, readPtr >>> 0)
      if (at === undefined || into === undefined) return readAt(fd, iovsPtr, count, offset, readPtr)
      const { file } = at
      const from = offset > BigInt(file.length) ? file.length : Number(offset)
      const length = Math.min(into.total, file.length - from)
      copy(file, from, into.iovecs, length)
      if (!open.held(at.slot, at.now)) return readAt(fd, iovsPtr, count, offset, readPtr)
      memory.u32(readPtr >>> 0, length)
      guest.attend()
      return Errno.SUCCESS
    },
    fd_seek: (fd: number, offset: bigint, whence: number, resultPtr: number): number => {
      const by = Number(offset)
      const told = open.slotOf(fd) >= 0 && buffers(resultPtr >>> 0, 0, resultPtr >>> 0) !== undefined
      for (;;) {
        const at = told ? fileAt(fd) : undefined
        const next = at === undefined ? -1 : (whence === 0 ? 0 : whence === 1 ? positionOf(at.now) : at.file.length) + by
        if (at === undefined || whence < 0 || whence > 2 || next < 0 || next > MOST) return seek(fd, offset, whence, resultPtr)
        if (!open.move(at.slot, at.now, next)) continue
        memory.u64(resultPtr >>> 0, BigInt(next))
        guest.attend()
        return Errno.SUCCESS
      }
    }
  }
  for (const [name, answer] of Object.entries(own)) table.set(name, answer)
}
