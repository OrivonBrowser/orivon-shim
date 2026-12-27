// Bytes put into memory that a program's threads store in meanwhile. To look at a byte and then write it would undo a store
// made between the two, which nothing would ever notice: here a byte changes only while it is what it was last known to be.

/** The bytes as numbers of four, copied where they do not start at a multiple of four. */
function words (bytes: Uint8Array): Int32Array {
  const whole = bytes.length & ~3
  return (bytes.byteOffset & 3) === 0
    ? new Int32Array(bytes.buffer, bytes.byteOffset, whole >> 2)
    : new Int32Array(bytes.slice(0, whole).buffer)
}

/**
 * Puts `given` into `live` where the two differ in `held`: each byte that is to be other than `held`, and is still that in
 * `live`. What a thread stored stays, whenever it does. The three have one length; `live` is the program's memory.
 */
export function exchange (live: Uint8Array, held: Uint8Array, given: Uint8Array): void {
  const byByte = (from: number, to: number): void => {
    for (let at = from; at < to; at++) {
      const [was, is] = [held[at] as number, given[at] as number]
      if (was !== is) Atomics.compareExchange(live, at, was, is)
    }
  }
  // Four at a time, from the first multiple of four in the program's memory, which is where a processor exchanges them.
  const first = Math.min(live.length, -live.byteOffset & 3)
  const memory = words(live.subarray(first))
  const [old, next] = [words(held.subarray(first)), words(given.subarray(first))]
  byByte(0, first)
  for (let index = 0; index < memory.length; index++) {
    const [was, is] = [old[index] as number, next[index] as number]
    if (was === is || Atomics.compareExchange(memory, index, was, is) === was) continue
    // Something is stored in one of the four: the others are still to change.
    byByte(first + index * 4, first + index * 4 + 4)
  }
  byByte(first + memory.length * 4, live.length)
}
