// Linux's names for the signal numbers a program uses, which are the ones `child_process` reports.

const NAMES = [
  'SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGILL', 'SIGTRAP', 'SIGABRT', 'SIGBUS', 'SIGFPE', 'SIGKILL', 'SIGUSR1', 'SIGSEGV',
  'SIGUSR2', 'SIGPIPE', 'SIGALRM', 'SIGTERM', 'SIGSTKFLT', 'SIGCHLD', 'SIGCONT', 'SIGSTOP', 'SIGTSTP', 'SIGTTIN',
  'SIGTTOU', 'SIGURG', 'SIGXCPU', 'SIGXFSZ', 'SIGVTALRM', 'SIGPROF', 'SIGWINCH', 'SIGIO', 'SIGPWR', 'SIGSYS'
] as const

/** The number of a name, or undefined for one that names no signal. */
export function signalNumber (name: string): number | undefined {
  const index = (NAMES as readonly string[]).indexOf(name)
  return index === -1 ? undefined : index + 1
}

export function signalName (signal: number): string {
  return NAMES[signal - 1] ?? 'SIGKILL'
}
