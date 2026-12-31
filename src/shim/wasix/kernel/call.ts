// What a thread's call waits with: a condition variable over whatever may change. A signal for the thread ends the wait
// with INTR, and the end of the process ends it for good.

import { Flag } from '../channel.js'
import { WALL_LOOK_MS } from './clock.js'
import type { WaitOptions, Waitable } from './types.js'
import { E, fail } from './errno.js'

/** Thrown out of a wait whose process has ended: the call is answered by the end, and nobody is left to hear. */
export class Gone extends Error {
  constructor () { super('the thread that asked is gone') }
}

/**
 * The rule for work that goes on after an `await`: before it changes the family (starts a process, replaces a program,
 * adds a descriptor, moves a folder), ask whether its thread still lives. A thread that was stopped meanwhile changes
 * nothing, and what it got too late goes back through whoever owns it.
 */
export function live (call: { readonly thread: { readonly ended: boolean } }): void {
  if (call.thread.ended) throw new Gone()
}

/** A wait in progress, as a report of a stalled program reads it. */
export interface Sleep {
  readonly sources: readonly Waitable[]
  readonly options: WaitOptions
  readonly since: number
}

/** The state of one thread that a wait looks at. */
export interface Waiter {
  readonly ended: boolean
  readonly channel: { hasFlag (flag: number): boolean }
  /** Waits in progress: what `interrupt` and the end of the thread call. */
  readonly waits: Set<(reason: Error) => void>
  readonly sleeps?: Set<Sleep> | undefined
}

/** A timer's most; a longer wait is armed again. */
const LONGEST_TIMER = 0x7fffffff

export async function waitFor<T> (thread: Waiter, sources: Iterable<Waitable>, check: () => T | undefined, options: WaitOptions = {}): Promise<T | undefined> {
  if (thread.ended) throw new Gone()
  // Most calls find what they came for. Nothing can change between this look and the subscriptions below, and what the look
  // itself changed is seen by the next one.
  const found = check()
  if (found !== undefined || options.once === true) return found
  return await new Promise<T | undefined>((resolve, reject) => {
    const unsubscribes: Array<() => void> = []
    let timer: ReturnType<typeof setTimeout> | undefined
    let over = false
    let checking = false
    let again = false
    let sleep: Sleep | undefined
    const finish = (settle: () => void): void => {
      if (over) return
      over = true
      if (timer !== undefined) clearTimeout(timer)
      for (const off of unsubscribes) off()
      thread.waits.delete(abort)
      if (sleep !== undefined) thread.sleeps?.delete(sleep)
      settle()
    }
    const abort = (reason: Error): void => finish(() => reject(reason))
    // A check may itself change a source, which calls back into it: run it again afterwards rather than inside itself.
    const attempt = (): void => {
      if (checking) { again = true; return }
      checking = true
      try {
        do {
          again = false
          if (over) return
          const value = check()
          if (value !== undefined) finish(() => resolve(value))
        } while (again)
      } catch (error) {
        finish(() => reject(error as Error))
      } finally {
        checking = false
      }
    }
    const arm = (until: number | (() => number)): void => {
      const moves = typeof until === 'function'
      const left = (moves ? until() : until) - performance.now()
      if (left <= 0) { finish(() => resolve(undefined)); return }
      if (left !== Infinity) timer = setTimeout(() => arm(until), Math.min(Math.ceil(left), moves ? WALL_LOOK_MS : LONGEST_TIMER))
    }

    thread.waits.add(abort)
    const held = [...sources]
    if (thread.sleeps !== undefined) thread.sleeps.add(sleep = { sources: held, options, since: performance.now() })
    // Subscribe before the first check, so no change between the two is lost.
    for (const source of held) unsubscribes.push(source.onChange(attempt))
    attempt()
    if (over) return
    // A signal that came before the wait began ends it now, as one that comes during it does.
    if (thread.channel.hasFlag(Flag.SIGNAL)) { abort(fail(E.INTR)); return }
    if (options.until !== undefined) arm(options.until)
  })
}
