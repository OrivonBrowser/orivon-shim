// The point a computing thread comes to when its word is set (preempt-checks.ts). The library calls it through
// `__orivon_preempt`, outside its own locks, and once as each thread starts, which is when the word's place is known.
//
// The loop's frames cannot be unwound: asyncify knows no call there. So a stack that a handler moves (fork, setjmp) is
// unwound and rewound from here alone, and the loop goes on when the handler returns. A forked child has the handler and
// not the loop: it may exec, exit or jump to a stack saved outside, and is ended if its handler returns.

import { WORD_AT } from '../../preempt-checks.js'
import { stackState, unwinding, type LoopEntry } from '../reentry.js'
import { direct } from '../direct.js'
import type { Guest, LocalFamily } from '../types.js'
import { stackPointerOf } from './functions.js'

/** Thrown to drop the frames of a stack that a handler left by `siglongjmp` in an asyncify build. */
export class LeftStack extends Error {}

/**
 * How far below the stack pointer a function that calls nothing keeps its variables without moving the pointer (LLVM's red zone for
 * WebAssembly). Such a function is what a check interrupts, so a handler's frames begin below that.
 */
const RED_ZONE = 128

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

/** What was not taken stays pending, and the next loop asks for it. */
function giveBack (guest: Guest, signals: readonly number[]): void {
  if (signals.length === 0) return
  guest.channel.giveBack(signals)
  const address = wordOf(guest)
  if (address !== 0) guest.memory.u32(address, 1)
}

function enter (guest: Guest, entry: LoopEntry): void {
  const state = stackState(guest)
  state.inHandlers++
  try {
    guest.onSignals([entry.signal])
  } finally {
    state.inHandlers--
  }
}

/** Runs a handler from its entry to its return, putting its stack back here each time it is moved. */
function untilReturned (guest: Guest, entry: LoopEntry): void {
  const state = stackState(guest)
  for (;;) {
    try {
      enter(guest, entry)
    } catch (error) {
      if (!(error instanceof LeftStack) || state.bottom !== entry.id) throw error
    }
    if (!unwinding(guest)) return
    // A jump to a stack that ends further out: this one is dropped, and the loop's with it.
    if (state.bottom !== entry.id) throw new LeftStack()
    const then = guest.onUnwound
    guest.onUnwound = undefined
    void then?.()
  }
}

/** Runs the handlers of `signals` over a loop that computes. */
function atLoop (guest: Guest, signals: readonly number[]): void {
  const state = stackState(guest)
  const depth = state.loops.length
  const pointer = stackPointerOf(guest)
  const at = Number(pointer?.value)
  if (pointer !== undefined) pointer.value = at - RED_ZONE
  let index = 0
  try {
    for (; index < signals.length; index++) {
      const entry = { id: ++state.loopsMade, signal: signals[index] as number }
      state.loops.push(entry)
      untilReturned(guest, entry)
      state.loops.length = depth
    }
  } finally {
    if (pointer !== undefined) pointer.value = at
    state.loops.length = depth
    giveBack(guest, signals.slice(index + 1))
  }
}

/** Enters the handler a forked child goes on in, whose parent took it from a loop. */
export function enterAlone (guest: Guest, entry: LoopEntry): void {
  enter(guest, entry)
  if (!unwinding(guest)) guest.abort(new Error('a child forked by a signal handler returned from the handler into a loop that only computes, which this host cannot copy: such a child must exec, exit or jump'))
}

export const preemptFunctions: LocalFamily = (guest) => {
  const preempt = (): void => {
    // The first call, as a thread starts, only says where the word is: what is pending waits for the next host call, from
    // which a forked child can go back into the program. A module with no checks has no word and only ever makes this one.
    const armed = wordOf(guest) !== 0
    setWord(guest)
    const address = wordOf(guest)
    if (!armed) return
    if (address !== 0) {
      const word = guest.memory.bytes(address, 4)
      Atomics.store(new Int32Array(word.buffer, word.byteOffset, 1), 0, 0)
    }
    guest.attend(atLoop)
  }
  // Not through `reentrant`: no saved stack ever holds this frame.
  direct.add(preempt)
  return { preempt }
}
