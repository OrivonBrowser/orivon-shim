// The mode of what a program makes. WASI's calls carry none, so the C library says it just before the call that makes the
// file (Linux number 10160), for that thread alone; the umask is taken from it, as Linux does.

import type { Call, Thread } from '../types.js'

const asked = new WeakMap<Thread, number>()

export function willCreate (thread: Thread, mode: number): void {
  asked.set(thread, mode & 0o7777)
}

/** The mode of what this call makes: the one asked for, or `fallback`, less the umask. */
export function takeMode (call: Call, fallback: number): number {
  const mode = asked.get(call.thread) ?? fallback
  asked.delete(call.thread)
  return mode & ~call.process.umask & 0o7777
}
