// A program whose bytes are rewritten before it is published, so that no start has to: `runnable` does what a start does
// (prepare.ts) and marks the result with a custom section, the first of the module, which engines pass over. A start
// takes marked bytes as they are, but that one which compiles them itself, and whoever publishes them again, gives those of an older
// host this one's two functions to grow the memory by (memory-bounds.ts growAhead). A mark that lies takes the rewriting from that program alone: its memory may then trap
// where another thread grew it.

import { Reader } from '../../module-info.js'
import { joined, leb } from '../../wasm-code.js'

const NAME = 'orivon.runnable'
/** Counts up when the rewriting changes, so that a program marked for an earlier one is rewritten at its start. */
const REWRITING = 2
const HEADER_BYTES = 8
const CUSTOM = 0

const mark = (): Uint8Array => {
  const name = new TextEncoder().encode(NAME)
  const body = [name.length, ...name, REWRITING]
  return joined([[CUSTOM, ...leb(body.length), ...body]])
}

export function isRunnable (bytes: Uint8Array): boolean {
  const expected = mark()
  return expected.every((byte, at) => bytes[HEADER_BYTES + at] === byte)
}

export function marked (bytes: Uint8Array): Uint8Array {
  return joined([bytes.subarray(0, HEADER_BYTES), mark(), withoutMark(bytes)])
}

/** What follows the header, without the mark of an earlier rewriting. */
function withoutMark (bytes: Uint8Array): Uint8Array {
  const reader = new Reader(bytes, HEADER_BYTES, bytes.length)
  if (reader.at < reader.end && reader.byte() === CUSTOM) {
    const size = reader.unsigned()
    const end = reader.at + size
    if (reader.name() === NAME) return bytes.subarray(end)
  }
  return bytes.subarray(HEADER_BYTES)
}
