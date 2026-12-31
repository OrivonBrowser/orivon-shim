// Reads and seeks of the files the site ships and of copies of the program's own, the look at a socket or an epoll that holds nothing, and small writes the kernel has
// room for, answered by the thread itself (shared-reads.ts). Whatever is not plainly one of those, a bad pointer or an odd argument
// included, goes to the kernel, which knows how to refuse it.

import { Errno } from '../../../wasi/errno.js'
import { E } from '../../errno.js'
import type { Iovec } from '../../../wasi/memory.js'
import { type Ahead, aheadIn, COPY, LOOK, PLACE_ONLY, PostedWrites, positionOf, sameFile, SharedReads } from '../../shared-reads.js'
import type { Guest, ImportFunction } from '../types.js'
import { namesOver } from './names.js'

/** Linux's number for recvfrom, which recv is, and the flags of a look that does not wait. */
const RECVFROM = 207
const PEEK = 0x2
const DONTWAIT = 0x40
/** What the kernel answers then: EAGAIN by its number here. */
const QUIET = -BigInt(E.AGAIN as number)

const MOST_IOVECS = 1024
/** A position is one word. */
const MOST = 0xffffffff

/** A shipped file, or a copy, as a descriptor has it at one moment: the bytes it lies in, its part of them, and the place where it is read next. */
interface FileNow { readonly file: Uint8Array, readonly begins: number, readonly size: number, readonly slot: number, readonly now: bigint }

type Answer = (...args: Array<number | bigint>) => number

/** Puts them in `table` before what is there, which has every call that is not theirs. */
export function readsOver (guest: Guest, table: Map<string, ImportFunction | object>): void {
  namesOver(guest, table)
  const { reads, writes, files = [], copies } = guest.run
  if (reads === undefined) return
  const posts = new PostedWrites(writes)
  const open = new SharedReads(reads, false, posts)
  const otherwise = (name: 'fd_read' | 'fd_pread' | 'fd_seek' | 'fd_write'): Answer => table.get(name) as Answer | undefined ?? ((...args) => guest.call(name, ...args))
  // A vfork child on this thread has descriptors of its own, which the block says nothing of.
  const finds = (fd: number, look: number): boolean => !guest.channel.lent && open.finds(fd, look)
  const syscall = table.get('syscall') as ((...given: Array<number | bigint>) => bigint) | undefined ?? ((...given) => BigInt(guest.call('syscall', ...given)))
  table.set('syscall', (number: number, fd: bigint, buffer: bigint, size: bigint, flags: bigint, from: bigint, fromLength: bigint): bigint => {
    const how = number === RECVFROM ? Number(flags) : 0
    if ((how & DONTWAIT) === 0 || (how & ~(DONTWAIT | PEEK)) !== 0 || size === 0n || !finds(Number(fd), LOOK.QUIET)) return syscall(number, fd, buffer, size, flags, from, fromLength)
    guest.attend()
    return QUIET
  })
  const { memory, channel } = guest
  /** What the last epoll answer said there is to read, by the place of each connection. */
  let ahead: Map<number, Ahead> | undefined
  table.set('epoll_wait', (epfd: number, eventsPtr: number, most: number, timeout: bigint, countPtr: number): number => {
    if (timeout !== 0n || most <= 0 || !finds(epfd, LOOK.IDLE) || buffers(eventsPtr >>> 0, 0, countPtr >>> 0) === undefined) {
      const answer = channel.call('epoll_wait', [epfd, eventsPtr, most, timeout, countPtr])
      ahead = channel.answeredWithData ? aheadIn(channel.answerData()) : undefined
      guest.attend()
      return answer
    }
    memory.u32(countPtr >>> 0, 0)
    guest.attend()
    return Errno.SUCCESS
  })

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
  const write = otherwise('fd_write')
  table.set('fd_write', (fd: number, iovsPtr: number, count: number, writtenPtr: number): number => {
    // Most writes are of one buffer to something with no place, and are asked about first.
    const from = guest.channel.lent || !open.has(fd) ? undefined : buffers(iovsPtr >>> 0, count, writtenPtr >>> 0)
    if (from !== undefined) guest.channel.settle()
    const place = from === undefined ? 0 : open.takes(fd, from.total, () => topOf(from.iovecs))
    if (from === undefined || place === 0) return write(fd, iovsPtr, count, writtenPtr)
    guest.channel.post(place, from.total, posts.next(), (into) => {
      let at = 0
      for (const { ptr, len } of from.iovecs) {
        if (len > 0) into.set(memory.bytes(ptr, len), at)
        at += len
      }
    }, () => { posts.posted() })
    memory.u32(writtenPtr >>> 0, from.total)
    guest.attend()
    return Errno.SUCCESS
  })
  /** The last byte of what they hold. */
  const topOf = (iovecs: readonly Iovec[]): number => {
    const last = iovecs.findLast(({ len }) => len > 0) as Iovec
    return memory.readU8(last.ptr + last.len - 1)
  }

  const readThere = otherwise('fd_read')
  const read: Answer = (fd, iovsPtr, count, readPtr): number => {
    const offer = ahead === undefined || channel.lent ? undefined : ahead.get(open.placeOf(fd as number))
    if (offer === undefined) return readThere(fd, iovsPtr, count, readPtr)
    ahead?.delete(offer.id)
    const into = buffers(iovsPtr as number >>> 0, count as number, readPtr as number >>> 0)
    const length = Math.min(into?.total ?? 0, offer.data.length)
    if (into === undefined || length === 0 || !open.takeAhead(fd as number, offer, length, length === offer.data.length)) return readThere(fd, iovsPtr, count, readPtr)
    memory.u32(readPtr as number >>> 0, memory.scatter(into.iovecs, offer.data.subarray(0, length)))
    guest.attend()
    return Errno.SUCCESS
  }
  table.set('fd_read', read)

  if (files.length === 0 && copies === undefined) return
  // Without a length, so that it reaches as far as the memory has grown.
  const copied = copies === undefined ? undefined : new Uint8Array(copies)
  const [readAt, seek] = [otherwise('fd_pread'), otherwise('fd_seek')]
  const copy = ({ file, begins }: FileNow, from: number, iovecs: readonly Iovec[], length: number): void => {
    let done = 0
    for (const { ptr, len } of iovecs) {
      if (done === length) break
      const part = Math.min(len, length - done)
      memory.bytes(ptr, part).set(file.subarray(begins + from + done, begins + from + done + part))
      done += part
    }
  }
  /** The file `fd` is, the place it has and where it is read next; undefined for the kernel's. */
  const fileAt = (fd: number): FileNow | undefined => {
    const slot = guest.channel.lent ? -1 : open.slotOf(fd)
    if (slot < 0) return undefined
    const now = open.now(slot)
    const number = open.fileOf(slot)
    const file = number === COPY ? copied : files[number]
    if (number === COPY) open.reading(slot)
    const [begins, size] = [open.beginsAt(slot), open.sizeOf(slot)]
    // Looked at again: closed meanwhile, the place may be another file's by now, or was while its words were read.
    return file === undefined || open.slotOf(fd) !== slot || !sameFile(open.now(slot), now) ? undefined : { file, begins, size, slot, now }
  }

  /** Where the file `fd` is read next, for a seek that asks no more than that: the bytes, and where they end, are the kernel's to tell. */
  const placeAt = (fd: number, whence: number): Pick<FileNow, 'size' | 'slot' | 'now'> | undefined => {
    const slot = guest.channel.lent || whence > 1 ? -1 : open.slotOf(fd)
    if (slot < 0) return undefined
    const now = open.now(slot)
    return open.fileOf(slot) !== PLACE_ONLY || open.slotOf(fd) !== slot || !sameFile(open.now(slot), now) ? undefined : { size: 0, slot, now }
  }

  const own = {
    fd_read: (fd: number, iovsPtr: number, count: number, readPtr: number): number => {
      const into = open.slotOf(fd) < 0 ? undefined : buffers(iovsPtr >>> 0, count, readPtr >>> 0)
      for (;;) {
        const at = into === undefined ? undefined : fileAt(fd)
        if (at === undefined || into === undefined) return read(fd, iovsPtr, count, readPtr)
        const from = positionOf(at.now)
        const length = Math.max(0, Math.min(into.total, at.size - from))
        // The bytes first: the place of a copy given back meanwhile, which moves no more, may hold another's by now.
        copy(at, from, into.iovecs, length)
        if (!open.move(at.slot, at.now, from + length)) continue
        memory.u32(readPtr >>> 0, length)
        guest.attend()
        return Errno.SUCCESS
      }
    },
    fd_pread: (fd: number, iovsPtr: number, count: number, offset: bigint, readPtr: number): number => {
      const file = fileAt(fd)
      const into = file === undefined || offset < 0n ? undefined : buffers(iovsPtr >>> 0, count, readPtr >>> 0)
      if (file === undefined || into === undefined) return readAt(fd, iovsPtr, count, offset, readPtr)
      const from = offset > BigInt(file.size) ? file.size : Number(offset)
      const length = Math.min(into.total, file.size - from)
      copy(file, from, into.iovecs, length)
      if (!sameFile(open.now(file.slot), file.now)) return readAt(fd, iovsPtr, count, offset, readPtr)
      memory.u32(readPtr >>> 0, length)
      guest.attend()
      return Errno.SUCCESS
    },
    fd_seek: (fd: number, offset: bigint, whence: number, resultPtr: number): number => {
      const by = Number(offset)
      const told = open.slotOf(fd) >= 0 && buffers(resultPtr >>> 0, 0, resultPtr >>> 0) !== undefined
      for (;;) {
        const at = told ? placeAt(fd, whence) ?? fileAt(fd) : undefined
        const next = at === undefined ? -1 : (whence === 0 ? 0 : whence === 1 ? positionOf(at.now) : at.size) + by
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
