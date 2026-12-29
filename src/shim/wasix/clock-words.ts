// The block of a process's clocks that its threads and the kernel share: what `clock_time_set` added to each of the four WASI
// clocks, in nanoseconds; and the moment the computer is taken to have started, which the steady clocks count from. A leaf.

export const CLOCK_WORDS = 5
const STARTED = 4

/** `started` in ms since the epoch, kept in nanoseconds. */
export function setStarted (words: SharedArrayBuffer, started: number): void {
  new BigInt64Array(words)[STARTED] = BigInt(Math.floor(started * 1e6))
}

/** The computer's start in ms since the epoch; the epoch itself where the block does not say, as an earlier kernel's does not. */
export const startedOf = (words: SharedArrayBuffer): number =>
  words.byteLength <= STARTED * BigInt64Array.BYTES_PER_ELEMENT ? 0 : Number(new BigInt64Array(words)[STARTED]) / 1e6
