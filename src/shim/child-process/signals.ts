// The signal names and numbers `kill` and `killSignal` take, as Linux numbers them.

import { codedError } from '../node-errors.js'

const NUMBERED = ['HUP', 'INT', 'QUIT', 'ILL', 'TRAP', 'ABRT', 'BUS', 'FPE', 'KILL', 'USR1', 'SEGV', 'USR2', 'PIPE', 'ALRM', 'TERM', 'STKFLT', 'CHLD', 'CONT', 'STOP', 'TSTP', 'TTIN', 'TTOU', 'URG', 'XCPU', 'XFSZ', 'VTALRM', 'PROF', 'WINCH', 'IO', 'PWR', 'SYS'].map((name) => `SIG${name}`)
const ALIASES: Readonly<Record<string, string>> = { SIGIOT: 'SIGABRT', SIGPOLL: 'SIGIO' }

/** The signals a Node child lives through when nothing listens: the ones Linux ignores, and those that only stop or continue a process. */
export const IGNORED_SIGNALS: ReadonlySet<string> = new Set(['SIGCHLD', 'SIGCONT', 'SIGURG', 'SIGWINCH', 'SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU'])

/** A signal as its name, `SIGTERM` when none is given; `ERR_UNKNOWN_SIGNAL` for anything Node does not have. */
export function signalName (signal: unknown): string {
  if (signal === undefined) return 'SIGTERM'
  const upper = typeof signal === 'string' ? signal.toUpperCase() : undefined
  const name = typeof signal === 'number' ? NUMBERED[signal - 1] : upper === undefined ? undefined : ALIASES[upper] ?? (NUMBERED.includes(upper) ? upper : undefined)
  if (name === undefined) throw codedError(TypeError, 'ERR_UNKNOWN_SIGNAL', `Unknown signal: ${String(signal)}`)
  return name
}
