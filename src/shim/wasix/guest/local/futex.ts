// Waiting on a place in memory and waking who waits there, straight on the shared memory: the engine's own wait queue
// is the futex, so no wake can be lost between the check of the value and the wait.

import { unsigned } from '../../../wasi/memory.js'
import { ARENA } from '../../arena/layout.js'
import { SHORT_WAIT_MS } from '../../channel.js'
import { E } from '../../errno.js'
import { unwinding } from '../reentry.js'
import type { Guest, LocalFamily } from '../types.js'

/** `__wasi_option_timestamp_t`: a tag byte, then the nanoseconds at 8. */
const TIMEOUT_BYTES = 16
const TIMEOUT_VALUE = 8
const SOME = 1
/** A wait that ends this long after its time was ended by a clock of coarse steps, or beside a very busy computer. */
const LATE_MS = 4
/** Some 31 years. The engine adds the time to its clock in nanoseconds: one near 292 years passes the end, and is over at once. */
const FOR_EVER_MS = 1e12

/**
 * The program's memory at least `end` bytes long, or undefined. Another thread may have grown it since this one last
 * looked, and `grow(0)` brings the length the thread sees up to date.
 */
function bufferTo (memory: WebAssembly.Memory, end: number): ArrayBufferLike | undefined {
  if (memory.buffer.byteLength < end) memory.grow(0)
  return memory.buffer.byteLength < end ? undefined : memory.buffer
}

/** What `read` answers of the program's memory, or undefined where a pointer of it is outside. */
function within<T> (read: () => T): T | undefined {
  try {
    return read()
  } catch (error) {
    if (error instanceof RangeError) return undefined
    throw error
  }
}

function writeFlag (guest: Guest, at: number, value: boolean): number {
  return within(() => { guest.memory.u8(at, value ? 1 : 0); return E.SUCCESS }) ?? E.FAULT
}

/** The memory an address is in, and where in it: the arena from its first address up, else the program's own. */
function placed (guest: Guest, address: number): [WebAssembly.Memory, number] {
  const { arena, memory } = guest.run
  return arena !== undefined && address >= ARENA ? [arena, address - ARENA] : [memory, address]
}

/** Wasmer answers true whether or not a thread was waiting; `futex_wake` says which it was, as its documentation does. */
function wake (guest: Guest, address: number, count: number): number {
  const at = unsigned(address)
  if ((at & 3) !== 0) return 0
  const [memory, offset] = placed(guest, at)
  const buffer = bufferTo(memory, offset + 4)
  return buffer === undefined ? 0 : Atomics.notify(new Int32Array(buffer, offset, 1), 0, count)
}

export const futexFunctions: LocalFamily = (guest) => ({
  futex_wait (address: number, expected: number, timeoutAt: number, wokenAt: number): number {
    const at = unsigned(address)
    if ((at & 3) !== 0) return E.INVAL
    const timeout = unsigned(timeoutAt)
    const flagAt = unsigned(wokenAt)
    const [held, offset] = placed(guest, at)
    const words = bufferTo(held, offset + 4)
    // Both are read before the wait: a flag that could not be written must be told before the thread sleeps.
    const asked = within(() => {
      guest.memory.bytes(flagAt, 1)
      guest.memory.bytes(timeout, TIMEOUT_BYTES)
      return guest.memory.readU8(timeout) === SOME ? Number(guest.memory.readU64(timeout + TIMEOUT_VALUE)) / 1e6 : Infinity
    })
    if (words === undefined || asked === undefined) return E.FAULT
    const limit = asked > FOR_EVER_MS ? Infinity : asked
    const word = new Int32Array(words, offset, 1)
    if (Atomics.load(word, 0) !== (expected | 0)) {
      // A thread that only retries a futex makes no other call: what is flagged is taken here too.
      guest.attend()
      return writeFlag(guest, flagAt, true)
    }

    // What was flagged while the program computed is attended to first. A flag raised from here on finds the address
    // and wakes the wait; one raised before the address is written is seen by the check.
    guest.attend()
    // The handler jumps or forks: the stack is unwinding, and the program must not sleep on the way out.
    if (unwinding(guest)) return writeFlag(guest, flagAt, true)
    guest.channel.waitingOn(at, expected | 0, limit)
    // A thread to be cancelled may have taken that signal just now, before it waits: it does not wait.
    const cancelled = guest.instance?.exports.__orivon_cancel_due
    // An interrupted wait is a spurious wake: "not woken" would read as a timeout to the C library.
    let woken = true
    let late = false
    const stay = typeof cancelled === 'function' && (cancelled as () => number)() === 1
    if (guest.channel.flags === 0 && !stay) {
      guest.cpu.blocks(guest.run.cpuSlot)
      const due = limit < SHORT_WAIT_MS ? performance.now() + limit : Infinity
      woken = Atomics.wait(word, 0, expected | 0, limit) !== 'timed-out'
      guest.cpu.wakes(guest.run.cpuSlot)
      late = !woken && performance.now() - due > LATE_MS
    }
    guest.channel.waitingOn(undefined)
    const result = writeFlag(guest, flagAt, woken)
    // The next one is to end in time; the call attends too.
    if (late) guest.call('$clock')
    else guest.attend()
    return result
  },

  futex_wake (address: number, wokenAt: number): number {
    return writeFlag(guest, unsigned(wokenAt), wake(guest, address, 1) > 0)
  },

  futex_wake_all (address: number, wokenAt: number): number {
    wake(guest, address, Infinity)
    return writeFlag(guest, unsigned(wokenAt), true)
  }
})
