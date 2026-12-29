// The latest time any thread of a program's family was told, for its steady clock and its wall clock. Each Worker counts from an origin of
// its own, and a browser rounds what it says of both by some microseconds, so two Workers do not agree; on Linux a clock never goes
// back from one thread to another, and programs order what they did by it. A leaf.

export const STEADY = 0
export const WALL = 1

export const latestWords = (): SharedArrayBuffer => new SharedArrayBuffer(2 * BigInt64Array.BYTES_PER_ELEMENT)

/** How far the wall clocks of two Workers differ at most, in nanoseconds (wasi/time.ts): one further back was set back. */
const WALLS_DIFFER = 2_000_000n
/** A thread that lost its processor between looking at the clock and telling it looks again before it takes the clock to be set back. */
const LOOKS = 3

/** What `read` says of a clock, or the latest time told of it where that is later. */
export function neverBack (words: BigInt64Array, clock: typeof STEADY | typeof WALL, read: () => bigint): bigint {
  let time = read()
  let latest = Atomics.load(words, clock)
  for (let looks = 0; ;) {
    if (time <= latest) {
      if (clock === STEADY || latest - time <= WALLS_DIFFER) return latest
      if (++looks < LOOKS) {
        latest = Atomics.load(words, clock)
        time = read()
        continue
      }
    }
    const found = Atomics.compareExchange(words, clock, latest, time)
    if (found === latest) return time
    latest = found
  }
}
