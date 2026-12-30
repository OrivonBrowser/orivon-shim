// A program that traps has done what Linux answers with a signal. A handler the program has for it runs here, once,
// on the alternate stack where it asked for one; the stack that trapped is gone, so the program ends by the signal
// when the handler returns, as Linux does when the same instruction faults again. A handler of a program built with
// fork may leave by siglongjmp instead: what sigsetjmp saved is a copy of the stack, which asyncify puts back.

import { linkedStack, stackRoomNow } from './local/contexts.js'
import type { Guest } from './types.js'

const SIGILL = 4
const SIGABRT = 6
const SIGBUS = 7
const SIGFPE = 8
const SIGSEGV = 11

/** The engine's words for a trap, and the signal Linux raises for the same fault. */
const FAULTS: ReadonlyArray<readonly [words: string, signal: number]> = [
  ['out of bounds', SIGSEGV],
  ['null function', SIGSEGV],
  ['signature mismatch', SIGSEGV],
  ['call stack', SIGSEGV],
  ['unaligned', SIGBUS],
  ['divide by zero', SIGFPE],
  ['remainder by zero', SIGFPE],
  ['unrepresentable', SIGFPE],
  ['integer overflow', SIGFPE],
  ['invalid conversion', SIGFPE]
]

/** What a handler is given to run on when the program ran out of its stack. */
const HANDLER_STACK = 65536

/**
 * A program that ran out of stack has its pointer at the end of it or past it, where the handler's first frame would
 * trap again. It goes to the bottom of the same stack: the frames there are those of the recursion, which is over.
 */
function makeRoom (guest: Guest): void {
  const pointer = linkedStack(guest)?.pointer === undefined ? guest.instance.exports.__stack_pointer : guest.stackPointer
  if (!(pointer instanceof WebAssembly.Global)) return
  const at = Number(pointer.value) >>> 0
  const { low } = stackRoomNow(guest)
  if (at < low + HANDLER_STACK / 4 || at > guest.run.memory.buffer.byteLength) pointer.value = low + HANDLER_STACK
}

/**
 * Answers the signal the program ends by after `error`, having run its handler. An `unreachable` is `abort` for most
 * compiled code, so it ends by SIGABRT unless the program handles SIGILL. Answers undefined when the handler left by a
 * jump the program goes on from. `tell` hears of a trap a handler is about to have.
 */
export function crashed (guest: Guest, error: unknown, tell: (fault: { readonly message: string, readonly stack: string }) => void): number | undefined {
  const words = String((error as Partial<Error>)?.message ?? '')
  const signal = FAULTS.find(([fault]) => words.includes(fault))?.[1]
  const handler = guest.instance?.exports.__orivon_crash
  let ran = false
  if (typeof handler === 'function') {
    tell({ message: words, stack: String((error as Partial<Error>)?.stack ?? '') })
    try {
      makeRoom(guest)
      ran = (handler as (signal: number) => number)(signal ?? SIGILL) === 1
    } catch {
      // The handler ended the program itself, or left by a jump with nowhere to land.
      ran = true
    }
    if (guest.onUnwound !== undefined) return undefined
  }
  return signal ?? (ran ? SIGILL : SIGABRT)
}
