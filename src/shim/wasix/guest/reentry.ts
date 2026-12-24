// What one guest keeps about its stack, and how a signal handler's frames come into a saved stack. A handler runs from
// inside an import: the kernel's answer flags a signal and the guest calls __wasm_signal. A fork or a setjmp in the
// handler, or a longjmp out of it, unwinds the handler's frames into JavaScript and on through the frames below the
// import. The import notes which handlers were running, and rewinding calls them again, outermost first. `call_dynamic`
// has a function of the program's below it, so it notes itself in the same list when unwound through, and is made again.

import { asyncifyOf, State, type Asyncify, type Globals } from './asyncify.js'
import { Snapshots } from './snapshots.js'
import type { Guest, ImportFunction } from './types.js'

/** An import that was running signal handlers when the stack was unwound: the signals left, and what it was to answer. */
export interface HandlerFrame {
  readonly signals: readonly number[]
  /** Set once the import has returned. */
  result: number | bigint | undefined
  /** Set where the import had yet to do its work when its handlers unwound: it is made again after them. */
  again?: boolean
  /** Set for a `call_dynamic`, which is made again and not a handler: the stack pointer it gives back after its call. */
  readonly through?: number
}

/** A vfork under way in this thread: where the parent goes on once the child has left. */
export interface Borrowed {
  readonly frames: Uint8Array
  readonly globals: Globals
  readonly handlers: readonly HandlerFrame[]
  readonly pidAt: number
  readonly pid: number
}

export interface StackState {
  /** Innermost first: unwinding pushes, rewinding pops. */
  handlers: HandlerFrame[]
  /** Signals that came while the stack was off the machine, run once it is back. */
  deferred: number[]
  busy: boolean
  /** Above zero while signal handlers run: they were entered from JavaScript, so their stack cannot suspend. */
  inHandlers: number
  /** Above zero while handlers run at a loop: a fork or setjmp there has no frames to come back to. */
  preempted: number
  /** What the import that the rewind lands on answers. */
  answer: bigint
  snapshots: Snapshots
  borrowed: Borrowed | undefined
  /** The `through` of the `call_dynamic` being made again, until it takes it. */
  passing: number | undefined
}

const states = new WeakMap<Guest, StackState>()

export function stackState (guest: Guest): StackState {
  let state = states.get(guest)
  if (state === undefined) {
    state = { handlers: [], deferred: [], busy: false, inHandlers: 0, preempted: 0, answer: 0n, snapshots: new Snapshots(), borrowed: undefined, passing: undefined }
    states.set(guest, state)
  }
  return state
}

const switchers = new WeakMap<Guest, Asyncify | null>()

export function switcher (guest: Guest): Asyncify | undefined {
  // Before the program is instantiated there is no stack of its to unwind, and nothing to remember.
  if (guest.instance === undefined) return undefined
  let found = switchers.get(guest)
  if (found === undefined) {
    found = asyncifyOf(guest.instance) ?? null
    switchers.set(guest, found)
  }
  return found ?? undefined
}

export function unwinding (guest: Guest): boolean {
  return switcher(guest)?.state() === State.UNWINDING
}

/**
 * Runs the program's handlers for `signals`, one at a time. A handler that unwound leaves the rest for when its frames are
 * back, and the import that asked for them says what it answers (reentrant).
 */
export function deliverSignals (guest: Guest, signals: readonly number[]): void {
  const state = stackState(guest)
  if (state.busy) {
    state.deferred.push(...signals)
    return
  }
  for (let index = 0; index < signals.length; index++) {
    state.inHandlers++
    let returned = false
    try {
      guest.onSignals([signals[index] as number])
      returned = true
    } finally {
      // A handler that left by an exception (siglongjmp) leaves the rest pending, for the next point.
      if (!returned && index + 1 < signals.length) guest.channel.giveBack(signals.slice(index + 1))
      state.inHandlers--
    }
    if (unwinding(guest)) {
      state.handlers.push({ signals: signals.slice(index), result: undefined })
      break
    }
  }
}

/**
 * Every import goes through this. An import that unwound out of a handler records what it answers, and while the stack is
 * rewound it calls the handlers again instead of doing its work a second time.
 */
export function reentrant (guest: Guest, fn: ImportFunction): ImportFunction {
  const call = fn as (...args: unknown[]) => unknown
  return (...args: never[]) => {
    const state = states.get(guest)
    let result: unknown
    if (state !== undefined && state.handlers.length > 0 && switcher(guest)?.state() === State.REWINDING) {
      const frame = state.handlers.pop() as HandlerFrame
      if (frame.through !== undefined) {
        state.passing = frame.through
        result = call(...args)
      } else {
        deliverSignals(guest, frame.signals)
        result = frame.again === true && !unwinding(guest) ? call(...args) : frame.result
      }
    } else {
      result = call(...args)
    }
    const top = stackState(guest).handlers.at(-1)
    if (top !== undefined && top.result === undefined && unwinding(guest)) top.result = result as number | bigint | undefined
    return result
  }
}
