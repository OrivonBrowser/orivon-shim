// Waiting on a place in memory and waking who waits there, straight on the shared memory.

import { unsigned } from '../../../wasi/memory.js'
import { E } from '../../errno.js'
import { Flag } from '../../channel.js'
import type { LocalFamily } from '../types.js'

export const futexFunctions: LocalFamily = (guest) => {
  /** The 32-bit place `address` names, or undefined when it names none. */
  const place = (address: number): { words: Int32Array, index: number } | undefined => {
    const at = unsigned(address)
    const { buffer } = guest.run.memory
    if (at % 4 !== 0 || at + 4 > buffer.byteLength) return undefined
    return { words: new Int32Array(buffer), index: at / 4 }
  }
  const woke = (address: number, count: number, resultPtr: number): number => {
    const found = place(address)
    if (found === undefined) return E.INVAL
    guest.memory.u8(resultPtr, Atomics.notify(found.words, found.index, count) > 0 ? 1 : 0)
    return E.SUCCESS
  }

  return {
    futex_wait: (address: number, expected: number, timeoutPtr: number, wokenPtr: number) => {
      const found = place(address)
      if (found === undefined) return E.INVAL
      // option_timestamp: a tag, then nanoseconds at byte 8.
      const limited = guest.memory.readU8(timeoutPtr) !== 0
      const milliseconds = limited ? Number(guest.memory.readU64(unsigned(timeoutPtr) + 8)) / 1e6 : Infinity
      guest.memory.bytes(wokenPtr, 1)
      guest.attend()
      guest.channel.waitingOn(unsigned(address))
      let woken = false
      if ((guest.channel.flags & (Flag.SIGNAL | Flag.END)) === 0) woken = Atomics.wait(found.words, found.index, expected, milliseconds) === 'ok'
      // A signal wakes the thread without a waker: the program takes it for a wake, never for its time running out.
      woken ||= (guest.channel.flags & Flag.SIGNAL) !== 0
      guest.channel.waitingOn(undefined)
      guest.attend()
      guest.memory.u8(wokenPtr, woken ? 1 : 0)
      return E.SUCCESS
    },
    futex_wake: (address: number, resultPtr: number) => woke(address, 1, resultPtr),
    futex_wake_all: (address: number, resultPtr: number) => woke(address, Infinity, resultPtr)
  }
}
