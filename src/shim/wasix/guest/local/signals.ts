// Running the program's signal handlers, and the three things about them only the thread itself can see:
//
// - The C library keeps the handlers and their default actions, but sets up the default actions only when a program first
//   calls `signal` or `sigaction`; before that any signal is a trap. `__wasm_sigaction` for SIGKILL sets them up.
// - A default action that ends the program does it by `abort`. Such a program ended by the signal, not by exiting, so the
//   `abort` inside its delivery tells the kernel which signal it was. `abort` raises SIGABRT, goes on when the handler
//   returns, raises it again and exits with 127; a program's own handler that raises SIGABRT once has done nothing of
//   the kind and goes on.
// - The kernel ends a waiting call with INTR for any signal. A read or a write goes on after the handler, unless the C
//   library says the handler has no SA_RESTART (`__orivon_interrupted`; a library that says nothing goes on always).
// - A wait for time alone (`thread_sleep`, a `poll_oneoff` of clocks) goes on after every handler, as under Wasmer: the
//   older C library turns any error of it into ENOTSUP, and one that can hear EINTR sleeps over the `syscall` import.
//   A wait that also watches a file answers INTR when a handler ran, and goes on when none did.

import { unsigned } from '../../../wasi/memory.js'
import type { CallName } from '../../abi.js'
import { stackState, unwinding } from '../reentry.js'
import type { Guest, ImportFunction, LocalFamily } from '../types.js'

const SIGABRT = 6
const SIGKILL = 9
/** `__WASI_DISPOSITION_DEFAULT`. */
const DISPOSITION_DEFAULT = 0
const INTR = 27
/** What `abort` exits with when its SIGABRT did not end it. */
const ABORTED = 127
/** What the first thread's `pthread_self` is: it names the thread the process began with. */
const FIRST_THREAD = 0x3fffffff

/** Signals whose default action ends the program. */
const FATAL: ReadonlySet<number> = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 24, 25, 26, 27, 29, 30, 31])
/** Calls that go on after a handler rather than answer INTR. */
const RESTARTED: readonly CallName[] = [
  'fd_read', 'fd_write', 'sock_recv', 'sock_recv_from', 'sock_send', 'sock_send_to', 'sock_accept', 'sock_accept_v2', 'proc_join'
]

/** The preview1 layout of a clock subscription: its type at 8, its timeout at 24, its flags at 40. */
const SUBSCRIPTION = { TAG: 8, TIMEOUT: 24, FLAGS: 40, SIZE: 48 } as const
const EVENT_CLOCK = 0
const CLOCK_ABSOLUTE = 1
/** A sleep has one clock; past this many the kernel's own answer stands. */
const MOST_CLOCKS = 64

export const signalsFunctions: LocalFamily = (guest: Guest) => {
  /** The signals being delivered, the innermost last. */
  const delivering: Array<{ readonly signal: number, aborts: number }> = []
  /** How many signals this thread has taken: counted, never reset, as a handler makes calls of its own. */
  let taken = 0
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
      delivering.push({ signal, aborts: 0 })
      try {
        handle?.(signal)
      } finally {
        delivering.pop()
      }
    }
  }

  guest.endedBy = (code) => {
    const running = delivering.at(-1)
    return code === ABORTED && running !== undefined && running.aborts > 1 && FATAL.has(running.signal) ? running.signal : undefined
  }

  /** Changes when a handler without SA_RESTART ran, or stays undefined where the C library does not say. */
  const interrupting = (): unknown => exported('__orivon_interrupted')?.()
  const cancelDue = (): boolean => exported('__orivon_cancel_due')?.() === 1
  /** What a call says of a handler that unwound out of it (HandlerFrame.goesOn), and what is asked once that has returned. */
  const counted = (): number | null => (interrupting() as number | undefined) ?? null
  guest.goesOn = (before) => counted() === before && !cancelDue()
  /** How many handlers have run, as the C library counts them; the signals taken where it does not say. */
  const caught = (): unknown => exported('__orivon_caught')?.() ?? taken

  /** Makes a call, and again for as long as `goOn` says the INTR it answered is not the program's to see. */
  const insist = (name: CallName, args: ReadonlyArray<number | bigint>, goOn: () => boolean): number => {
    for (;;) {
      const before = taken
      const result = guest.call(name, ...args)
      // A handler that left the stack (fork, longjmp) has the call to itself: nothing more is asked while unwinding.
      if (result !== INTR || taken === before || unwinding(guest) || !goOn()) return result
    }
  }

  const restarted = Object.fromEntries(RESTARTED.map((name): [CallName, ImportFunction] => [
    name, (...args: number[]) => {
      const before = counted()
      const result = insist(name, args, () => counted() === before && !cancelDue())
      if (result === INTR && unwinding(guest)) {
        const frame = stackState(guest).handlers.at(-1)
        if (frame !== undefined) frame.goesOn = before
      }
      return result
    }
  ]))

  /** Sleeps on after every handler, telling `call` how long the sleep has lasted: a sleep cannot say INTR. */
  const sleep = (call: (slept: bigint) => number): number => {
    const started = performance.now()
    let slept = 0n
    for (;;) {
      const before = taken
      const result = call(slept)
      if (result !== INTR || taken === before || unwinding(guest)) return result
      slept = BigInt(Math.round((performance.now() - started) * 1e6))
    }
  }

  /** The subscriptions of a `poll_oneoff` that waits for nothing but time, or undefined. */
  const clocksAlone = (at: number, count: number): DataView[] | undefined => {
    if (count < 1 || count > MOST_CLOCKS) return undefined
    let views: DataView[]
    try {
      const { buffer, byteOffset } = guest.memory.bytes(at, count * SUBSCRIPTION.SIZE)
      views = Array.from({ length: count }, (_, index) => new DataView(buffer, byteOffset + index * SUBSCRIPTION.SIZE, SUBSCRIPTION.SIZE))
    } catch { return undefined }
    return views.every((view) => view.getUint8(SUBSCRIPTION.TAG) === EVENT_CLOCK) ? views : undefined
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
      const self = unsigned(tid) === guest.run.tid || (unsigned(tid) === FIRST_THREAD && guest.run.tid === guest.run.pid)
      if (signal === SIGABRT && self && running !== undefined) running.aborts++
      return guest.call('thread_signal', tid, signal)
    },
    thread_sleep: (nanoseconds: bigint) => sleep((slept) => guest.call('thread_sleep', slept < nanoseconds ? nanoseconds - slept : 0n)),
    poll_oneoff: (subscriptionsPtr: number, eventsPtr: number, count: number, countPtr: number) => {
      const call = (): number => guest.call('poll_oneoff', subscriptionsPtr, eventsPtr, count, countPtr)
      const clocks = clocksAlone(unsigned(subscriptionsPtr), unsigned(count))
      if (clocks === undefined) {
        if (exported('__orivon_caught') === undefined) return call()
        // Only a signal that ran a handler ends the wait; one that was ignored leaves it standing.
        for (;;) {
          const before = caught()
          const seen = taken
          const result = call()
          const ends = caught() !== before || cancelDue()
          if (result !== INTR || taken === seen || unwinding(guest) || ends) return result
        }
      }
      // A relative timeout is shortened in place while it sleeps out the rest, then put back.
      const relative = clocks.filter((view) => (view.getUint16(SUBSCRIPTION.FLAGS, true) & CLOCK_ABSOLUTE) === 0)
        .map((view) => ({ view, timeout: view.getBigUint64(SUBSCRIPTION.TIMEOUT, true) }))
      try {
        return sleep((slept) => {
          for (const { view, timeout } of relative) view.setBigUint64(SUBSCRIPTION.TIMEOUT, slept < timeout ? timeout - slept : 0n, true)
          return call()
        })
      } finally {
        for (const { view, timeout } of relative) view.setBigUint64(SUBSCRIPTION.TIMEOUT, timeout, true)
      }
    }
  }
}
