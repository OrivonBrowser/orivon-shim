// Node hands a socket that is not net's each frame's parts as writes of their own, corked together: a DATA frame as its
// header, its padding length, its payload and its padding. A socket of net's gets one buffer.

const DATA = 0
const PADDED = 0x8
const HEADER = 9

/** The writes of one chunk nghttp2 has to send. */
export function frameParts (chunk: Uint8Array): Uint8Array[] {
  const length = chunk.length < HEADER ? -1 : (chunk[0]! << 16) | (chunk[1]! << 8) | chunk[2]!
  if (chunk[3] !== DATA || length + HEADER !== chunk.length) return [chunk]
  const header = chunk.subarray(0, HEADER)
  if ((chunk[4]! & PADDED) === 0) return [header, chunk.subarray(HEADER)].filter((part) => part.length > 0)
  const end = chunk.length - chunk[HEADER]!
  return [header, chunk.subarray(HEADER, HEADER + 1), chunk.subarray(HEADER + 1, end), chunk.subarray(end)].filter((part) => part.length > 0)
}
