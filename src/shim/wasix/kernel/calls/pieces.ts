// A write to a stream, copied out of the program a piece at a time: a write that waits for room holds one piece of
// what the program asked for, never all of it.

import type { Iovec } from '../../../wasi/memory.js'
import { Gone } from '../call.js'
import { LIMITS } from '../limits.js'
import type { Call, OpenFile } from '../types.js'

/** Whether bytes written to `file` are a stream, which may be taken in parts, rather than messages or a position. */
export function takesPieces (file: OpenFile): boolean {
  return file.kind === 'pipe' || (file.kind === 'socket' && file.filetype === 6)
}

/** The bytes of `iovecs` from `at`, `length` of them. */
export function gatherAt (call: Call, iovecs: readonly Iovec[], at: number, length: number): Uint8Array {
  const out = new Uint8Array(length)
  let skip = at
  let filled = 0
  for (const iov of iovecs) {
    if (filled >= length) break
    if (skip >= iov.len) { skip -= iov.len; continue }
    const part = Math.min(iov.len - skip, length - filled)
    out.set(call.memory.bytes(iov.ptr + skip, part), filled)
    filled += part
    skip = 0
  }
  return out
}

/**
 * Writes `total` bytes of `iovecs` through `write`, piece by piece, and answers how much was taken. A piece taken in
 * part ends the write, and so does an error once something has gone.
 */
export async function writeInPieces (call: Call, iovecs: readonly Iovec[], total: number, write: (piece: Uint8Array) => Promise<number>): Promise<number> {
  let sent = 0
  do {
    const size = Math.min(total - sent, LIMITS.writePieceBytes)
    let written: number
    try {
      written = await write(gatherAt(call, iovecs, sent, size))
    } catch (error) {
      if (sent > 0 && !(error instanceof Gone)) return sent
      throw error
    }
    sent += written
    if (written < size) break
  } while (sent < total)
  return sent
}
