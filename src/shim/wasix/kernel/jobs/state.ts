// What a process has for job control: its group and session, whether it is stopped, and which of the job signals its C
// library ignores, handles or blocks. A child copies it, `exec` keeps what Linux keeps.

import type { SignalInfo } from '../signal-state.js'
import type { Thread } from '../types.js'

export const SIGHUP = 1
export const SIGCONT = 18
export const SIGSTOP = 19
export const SIGTSTP = 20
export const SIGTTIN = 21
export const SIGTTOU = 22
export const SIGCHLD = 17
export const SIGURG = 23
export const SIGWINCH = 28

export const STOP_SIGNALS: ReadonlySet<number> = new Set([SIGSTOP, SIGTSTP, SIGTTIN, SIGTTOU])
/** Signals the library tells the kernel about: by default they do nothing or stop, so a default one must not end a wait. */
export const QUIET_SIGNALS: ReadonlySet<number> = new Set([SIGCHLD, SIGCONT, SIGTSTP, SIGTTIN, SIGTTOU, SIGURG, SIGWINCH])

/** The session of the program the site started, led by no process: as a command's is its shell's. */
export const SITE_SESSION = 0x3ffffffe

export const bit = (signal: number): number => 1 << (signal - 1)

export interface Dispositions {
  /** Bit `signal - 1` for each signal below 32 that is ignored, handled or blocked. */
  ignored: number
  handled: number
  blocked: number
  /** SA_NOCLDSTOP on SIGCHLD: no SIGCHLD when a child stops or goes on. */
  noChildStop: boolean
  /** True once the library has told the kernel: until then the older rules apply. */
  told: boolean
  /** The library says when a vfork's parent has its actions and mask back, so what is sent meanwhile may wait for that. */
  saysAfterVfork: boolean
  /** A vfork child's actions are a table of its own in this library, so the parent's other threads take signals meanwhile. */
  ownVforkActions?: boolean
}

export interface WaitingSignal extends SignalInfo {
  /** The thread it was sent to, or undefined for the process. */
  readonly thread: Thread | undefined
  readonly endsUnheard: boolean
}

export interface Job {
  pgid: number
  sid: number
  /** The signal that stopped it, or 0 while it runs. */
  stopped: number
  /** When it was told to, on `performance.now()`'s clock. */
  stoppedAt: number
  /** A stop or a continue its parent has not yet waited for. */
  stopReport: number
  continueReport: boolean
  /** When it was told to go on, on the same clock. */
  continuedAt: number
  /** It ran `exec`: its parent may no longer move it to another group. */
  execed: boolean
  /** Its parent is gone: `getppid` answers 1. */
  orphaned: boolean
  signals: Dispositions
  /** Calls and their answers that wait for it to go on. */
  held: Array<() => void>
  /** The signals sent meanwhile, held as a blocked one is: one of each standard signal, every real-time one in order. */
  waiting: WaitingSignal[]
}

export function createJob (pid: number, parent: Job | undefined): Job {
  return {
    pgid: parent?.pgid ?? pid,
    sid: parent?.sid ?? SITE_SESSION,
    stopped: 0,
    stoppedAt: 0,
    stopReport: 0,
    continueReport: false,
    continuedAt: 0,
    execed: false,
    orphaned: false,
    signals: parent === undefined ? { ignored: 0, handled: 0, blocked: 0, noChildStop: false, told: false, saysAfterVfork: false } : { ...parent.signals },
    held: [],
    waiting: []
  }
}

/** `exec`: handled signals go back to their default, ignored and blocked stay. */
export function jobForExec (job: Job): void {
  job.execed = true
  job.signals = { ...job.signals, handled: 0, noChildStop: false, saysAfterVfork: false, ownVforkActions: false }
}
