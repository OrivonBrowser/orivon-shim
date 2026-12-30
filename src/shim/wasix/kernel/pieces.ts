// A write to a stream, copied out of the program a piece at a time: a write that waits for room holds one piece of
// what the program asked for, never all of it.

import type { Iovec } from '../../wasi/memory.js'
import { pieceOf } from './bytes.js'
import { Gone } from './call.js'
import { LIMITS } from './limits.js'
import type { Call } from './types.js'

/** The bytes of `iovecs` from `at`, `length` of them, for one queue or file: nobody changes them after. */
export function gatherAt (call: Call, iovecs: readonly Iovec[], at: number, length: number): Uint8Array {
  const out = pieceOf(length)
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
 * Writes `length` bytes through `write`, a piece of `slice` at a time, and answers how much was taken. A piece taken in
 * part ends the write, and so does an error once something has gone. What an open stream's `writeFrom` is made of.
 */
export async function writeInPieces (length: number, slice: (from: number, to: number) => Uint8Array, write: (piece: Uint8Array) => Promise<number>): Promise<number> {
  let sent = 0
  do {
    const size = Math.min(length - sent, LIMITS.writePieceBytes)
    let written: number
    try {
      written = await write(slice(sent, sent + size))
    } catch (error) {
      if (sent > 0 && !(error instanceof Gone)) return sent
      throw error
    }
    sent += written
    if (written < size) break
  } while (sent < length)
  return sent
}
