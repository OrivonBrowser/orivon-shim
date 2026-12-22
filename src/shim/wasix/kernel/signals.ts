// What a signal does when it arrives: set it for a thread that handles it, or take its default action.

import type { Kernel, Process, Thread } from './types.js'

export const SIGABRT = 6
export const SIGKILL = 9
export const SIGCHLD = 17

/** Signals whose default action is to be ignored, or to stop, which this host has no way to do: CHLD, CONT, STOP, TSTP, TTIN, TTOU, URG, WINCH. */
const IGNORED_BY_DEFAULT: ReadonlySet<number> = new Set([17, 18, 19, 20, 21, 22, 23, 28])

/** Puts `signal` on a thread: it takes it when its call returns, and a call that waits fails with INTR. */
export function postSignal (thread: Thread, signal: number): void {
  if (thread.ended) return
  thread.channel.addSignal(signal)
  thread.interrupt()
}

export function deliver (kernel: Kernel, process: Process, signal: number, thread?: Thread): void {
  if (signal === 0 || process.status !== undefined) return
  if (signal === SIGKILL) { kernel.endProcess(process, { signal }); return }
  if (!process.signals.handled) {
    if (process.signals.ignored.has(signal) || IGNORED_BY_DEFAULT.has(signal)) return
    kernel.endProcess(process, { signal })
    return
  }
  const target = thread ?? process.threads.values().next().value
  if (target !== undefined) postSignal(target, signal)
}
