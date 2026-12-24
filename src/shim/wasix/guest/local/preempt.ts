// The point a computing thread comes to when its word is set (preempt-checks.ts). The library calls it through
// `__orivon_preempt`, outside its own locks, and once as each thread starts, which is when the word's place is known.

import { WORD_AT } from '../../preempt-checks.js'
import { stackState, unwinding } from '../reentry.js'
import { direct } from '../direct.js'
import type { Guest, LocalFamily } from '../types.js'

/** Thrown to drop the frames of a stack that a handler left by `siglongjmp` in an asyncify build. */
export class LeftStack extends Error {}

/** Where the module keeps this thread's word, as the rewritten module and the library say it; 0 where neither does. */
function wordOf (guest: Guest): number {
  const at = guest.instance?.exports[WORD_AT]
  return at instanceof WebAssembly.Global ? Number(at.value) >>> 0 : 0
}

/** Tells the kernel where this thread looks, once the module knows: after a fork or exec it is a new channel. */
export function armPreemption (guest: Guest): void {
  const address = wordOf(guest)
  if (address !== 0) guest.channel.preemptAt(address)
}

function setWord (guest: Guest): void {
  const at = guest.instance?.exports[WORD_AT]
  const word = guest.instance?.exports.__orivon_preempt_word_at
  if (at instanceof WebAssembly.Global && typeof word === 'function' && Number(at.value) === 0) {
    at.value = (word as () => number)() >>> 0
    armPreemption(guest)
  }
}

export const preemptFunctions: LocalFamily = (guest) => {
  const preempt = (): void => {
    // The first call, as a thread starts, only says where the word is. A handler run from here could not fork or jump,
    // so what is pending waits for the next host call. A module with no checks has no word and only ever makes this one.
    const armed = wordOf(guest) !== 0
    setWord(guest)
    const address = wordOf(guest)
    if (!armed) return
    if (address !== 0) {
      const word = guest.memory.bytes(address, 4)
      Atomics.store(new Int32Array(word.buffer, word.byteOffset, 1), 0, 0)
    }
    if (guest.channel.flags === 0) return
    const state = stackState(guest)
    state.preempted++
    try {
      guest.attend()
    } finally {
      state.preempted--
    }
    if (!unwinding(guest)) return
    // Only a jump unwinds from here (fork and setjmp answer NOTSUP): the frames below are dropped, not saved.
    const frame = state.handlers.pop()
    if (frame !== undefined && frame.signals.length > 1) {
      guest.channel.giveBack(frame.signals.slice(1))
      if (address !== 0) guest.memory.u32(address, 1)
    }
    throw new LeftStack()
  }
  // Not through `reentrant`: no saved stack ever holds this frame.
  direct.add(preempt)
  return { preempt }
}
