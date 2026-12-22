// Running the program's signal handlers, and the three things about them only the thread itself can see:
//
// - The C library keeps the handlers and their default actions, but sets up the default actions only when a program first
//   calls `signal` or `sigaction`; before that any signal is a trap. `__wasm_sigaction` for SIGKILL sets them up.
// - A default action that ends the program does it by `abort`. Such a program ended by the signal, not by exiting, so the
//   first `abort` inside its delivery tells the kernel which signal it was.
// - The kernel ends a waiting call with INTR for any signal. A read or a write goes on after the handler, as for one
//   installed with `signal`, and so does a sleep that only a signal nobody has to handle woke.

import { unsigned } from '../../../wasi/memory.js'
import type { CallName } from '../../abi.js'
import { unwinding } from '../reentry.js'
import type { Guest, ImportFunction, LocalFamily } from '../types.js'

const SIGABRT = 6
const SIGKILL = 9
/** `__WASI_DISPOSITION_DEFAULT`. */
const DISPOSITION_DEFAULT = 0
const INTR = 27
/** What the first thread's `pthread_self` is: it names the thread the process began with. */
const FIRST_THREAD = 0x3fffffff

/** Signals whose default action ends the program. */
const FATAL: ReadonlySet<number> = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 24, 25, 26, 27, 29, 30, 31])
/** Signals whose default action is nothing: CHLD, CONT, URG, WINCH. */
const HARMLESS: ReadonlySet<number> = new Set([17, 18, 23, 28])

/** Calls that go on after a handler rather than answer INTR. */
const RESTARTED: readonly CallName[] = [
  'fd_read', 'fd_write', 'sock_recv', 'sock_recv_from', 'sock_send', 'sock_send_to', 'sock_accept', 'sock_accept_v2', 'proc_join'
]

/** The preview1 layout of a clock subscription: its type at 8, its timeout at 24, its flags at 40. */
const SUBSCRIPTION = { TAG: 8, TIMEOUT: 24, FLAGS: 40, SIZE: 48 } as const
const EVENT_CLOCK = 0
const CLOCK_ABSOLUTE = 1

export const signalsFunctions: LocalFamily = (guest: Guest) => {
  /** The signals being delivered, the innermost last. */
  const delivering: number[] = []
  /** How many signals this thread has taken, and whether any of the last ones needs the program to hear of it. */
  let taken = 0
  let takenHarmless = true
  let handlerName = '__wasm_signal'
  let settingUp = false

  const exported = (name: string): ((...args: number[]) => unknown) | undefined => {
    const found = guest.instance?.exports[name]
    return typeof found === 'function' ? found as (...args: number[]) => unknown : undefined
  }

  guest.onSignals = (signals) => {
    const handle = exported(handlerName)
    for (const signal of signals) {
      taken++
      takenHarmless &&= HARMLESS.has(signal)
      delivering.push(signal)
      try {
        handle?.(signal)
      } finally {
        delivering.pop()
      }
    }
  }

  /** Makes a call, and again for as long as `goOn` says the INTR it answered is not the program's to see. */
  const insist = (name: CallName, args: ReadonlyArray<number | bigint>, goOn: () => boolean): number => {
    for (;;) {
      const before = taken
      takenHarmless = true
      const result = guest.call(name, ...args)
      // A handler that left the stack (fork, longjmp) has the call to itself: nothing more is asked while unwinding.
      if (result !== INTR || taken === before || unwinding(guest) || !goOn()) return result
    }
  }

  const restarted = Object.fromEntries(RESTARTED.map((name): [CallName, ImportFunction] => [
    name, (...args: number[]) => insist(name, args, () => true)
  ]))

  /** Sleeps out what is left after a signal the program has nothing to do with. */
  const sleep = (nanoseconds: bigint, call: (left: bigint) => number): number => {
    const started = performance.now()
    let left = nanoseconds
    for (;;) {
      const before = taken
      takenHarmless = true
      const result = call(left)
      if (result !== INTR || taken === before || !takenHarmless || unwinding(guest)) return result
      const slept = BigInt(Math.round((performance.now() - started) * 1e6))
      left = slept >= nanoseconds ? 0n : nanoseconds - slept
    }
  }

  return {
    ...restarted,
    callback_signal: (namePtr: number, length: number) => {
      handlerName = guest.memory.string(namePtr, length)
      // Before the kernel is told: once it is, a signal may arrive, and the defaults must be in place.
      const setUp = exported('__wasm_sigaction')
      if (setUp !== undefined && !settingUp) {
        settingUp = true
        try { setUp(SIGKILL, DISPOSITION_DEFAULT) } finally { settingUp = false }
      }
      guest.call('callback_signal', namePtr, length)
    },
    thread_signal: (tid: number, signal: number) => {
      const running = delivering.at(-1)
      const result = guest.call('thread_signal', tid, signal)
      // `abort` raising SIGABRT from inside a fatal signal's delivery, and coming back: the default action.
      const self = unsigned(tid) === guest.run.tid || (unsigned(tid) === FIRST_THREAD && guest.run.tid === guest.run.pid)
      if (signal === SIGABRT && self && running !== undefined && FATAL.has(running)) guest.call('$signal_exit', running)
      return result
    },
    thread_sleep: (nanoseconds: bigint) => sleep(nanoseconds, (left) => guest.call('thread_sleep', left)),
    poll_oneoff: (subscriptionsPtr: number, eventsPtr: number, count: number, countPtr: number) => {
      const call = (): number => guest.call('poll_oneoff', subscriptionsPtr, eventsPtr, count, countPtr)
      if (count !== 1) return call()
      // One relative clock alone is a sleep; its timeout is shortened in place while it sleeps out the rest, then put back.
      let view: DataView
      try { view = new DataView(guest.run.memory.buffer, unsigned(subscriptionsPtr), SUBSCRIPTION.SIZE) } catch { return call() }
      if (view.getUint8(SUBSCRIPTION.TAG) !== EVENT_CLOCK || (view.getUint16(SUBSCRIPTION.FLAGS, true) & CLOCK_ABSOLUTE) !== 0) return call()
      const timeout = view.getBigUint64(SUBSCRIPTION.TIMEOUT, true)
      const result = sleep(timeout, (left) => {
        view.setBigUint64(SUBSCRIPTION.TIMEOUT, left, true)
        return call()
      })
      view.setBigUint64(SUBSCRIPTION.TIMEOUT, timeout, true)
      return result
    }
  }
}
