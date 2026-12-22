// Waiting on a place in memory and waking who waits there, straight on the shared memory: the engine's own wait queue
// is the futex, so no wake can be lost between the check of the value and the wait.

import { unsigned } from '../../../wasi/memory.js'
import { E } from '../../errno.js'
import type { Guest, LocalFamily } from '../types.js'

/** `__wasi_option_timestamp_t`: a tag byte, then the nanoseconds at 8. */
const TIMEOUT_BYTES = 16
const TIMEOUT_VALUE = 8
const SOME = 1

/**
 * The program's memory at least `end` bytes long, or undefined. Another thread may have grown it since this one last
 * looked, and `grow(0)` brings the length the thread sees up to date.
 */
function bufferTo (memory: WebAssembly.Memory, end: number): ArrayBufferLike | undefined {
  if (memory.buffer.byteLength < end) memory.grow(0)
  return memory.buffer.byteLength < end ? undefined : memory.buffer
}

function writeFlag (memory: WebAssembly.Memory, at: number, value: boolean): number {
  const buffer = bufferTo(memory, at + 1)
  if (buffer === undefined) return E.FAULT
  new Uint8Array(buffer)[at] = value ? 1 : 0
  return E.SUCCESS
}

/** Wasmer answers true whether or not a thread was waiting; `futex_wake` says which it was, as its documentation does. */
function wake (guest: Guest, address: number, count: number): number {
  const at = unsigned(address)
  if ((at & 3) !== 0) return 0
  const buffer = bufferTo(guest.run.memory, at + 4)
  return buffer === undefined ? 0 : Atomics.notify(new Int32Array(buffer, at, 1), 0, count)
}

export const futexFunctions: LocalFamily = (guest) => ({
  futex_wait (address: number, expected: number, timeoutAt: number, wokenAt: number): number {
    const { memory } = guest.run
    const at = unsigned(address)
    if ((at & 3) !== 0) return E.INVAL
    const timeout = unsigned(timeoutAt)
    const flagAt = unsigned(wokenAt)
    const buffer = bufferTo(memory, Math.max(at + 4, timeout + TIMEOUT_BYTES, flagAt + 1))
    if (buffer === undefined) return E.FAULT
    const view = new DataView(buffer)
    const limit = view.getUint8(timeout) === SOME ? Number(view.getBigUint64(timeout + TIMEOUT_VALUE, true)) / 1e6 : Infinity
    const word = new Int32Array(buffer, at, 1)
    if (Atomics.load(word, 0) !== (expected | 0)) {
      // A thread that only retries a futex makes no other call: what is flagged is taken here too.
      guest.attend()
      return writeFlag(memory, flagAt, true)
    }

    // What was flagged while the program computed is attended to first. A flag raised from here on finds the address
    // and wakes the wait; one raised before the address is written is seen by the check.
    guest.attend()
    guest.channel.waitingOn(at)
    // An interrupted wait is a spurious wake: "not woken" would read as a timeout to the C library.
    let woken = true
    if (guest.channel.flags === 0) woken = Atomics.wait(word, 0, expected | 0, limit) !== 'timed-out'
    guest.channel.waitingOn(undefined)
    const result = writeFlag(memory, flagAt, woken)
    guest.attend()
    return result
  },

  futex_wake (address: number, wokenAt: number): number {
    return writeFlag(guest.run.memory, unsigned(wokenAt), wake(guest, address, 1) > 0)
  },

  futex_wake_all (address: number, wokenAt: number): number {
    wake(guest, address, Infinity)
    return writeFlag(guest.run.memory, unsigned(wokenAt), true)
  }
})
