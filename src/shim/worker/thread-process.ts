// The `process` of a worker_threads thread, as Node's is in a worker: a few members the thread cannot have are gone or
// refuse with `ERR_WORKER_UNSUPPORTED_OPERATION`, and the diagnostic report names the thread. Applied by
// runtime-thread.ts after setupChildProcess has given the thread the process a forked child has; a forked child's own
// `process` keeps every one of these.
//
// Which members, as Node 24.11.1 answers in a worker (each `typeof` and each call measured):
// - `abort`, `chdir`, `setuid`, `seteuid`, `setgid`, `setegid`, `setgroups` and `initgroups` are functions that throw
//   `TypeError [ERR_WORKER_UNSUPPORTED_OPERATION]: process.<name>() is not supported in workers`;
// - `umask(mask)` throws `Setting process.umask() is not supported in workers`, and `umask()` reads the mask;
// - `_debugEnd`, `_debugProcess`, `_startProfilerIdleNotifier` and `_stopProfilerIdleNotifier` do not exist.
// Everything else (`exit`, which ends only the thread, `kill`, `env`, `title`, `cwd`, `stdin` and the rest) is a worker's
// as it is a main thread's. `execve` warns and throws `Calling process.execve is not supported in workers`.

import { codedError } from '../node-errors.js'

/** What Node's `ERR_WORKER_UNSUPPORTED_OPERATION` says of `what`. */
function unsupported (what: string): Error {
  return codedError(TypeError, 'ERR_WORKER_UNSUPPORTED_OPERATION', `${what} is not supported in workers`)
}

/** Node's stand-in for a member a worker lacks: a function named `unavailableInWorker`, taking no argument. */
function unavailable (what: string): () => never {
  return function unavailableInWorker (): never { throw unsupported(what) }
}

const REFUSING = ['abort', 'chdir', 'setuid', 'seteuid', 'setgid', 'setegid', 'setgroups', 'initgroups'] as const
const ABSENT = ['_debugEnd', '_debugProcess', '_startProfilerIdleNotifier', '_stopProfilerIdleNotifier'] as const

interface Reporting {
  getReport?: (err?: object) => { header?: Record<string, unknown> }
}

/** Gives `proc`, the process of the thread numbered `threadId`, what Node's `process` has in a worker. */
export function restrictThreadProcess (proc: object, threadId: number): void {
  const target = proc as Record<string, unknown>
  for (const name of REFUSING) target[name] = unavailable(`process.${name}()`)
  for (const name of ABSENT) delete target[name]
  target.execve = function execve (): never {
    ;(target.emitWarning as ((message: string, type: string) => void) | undefined)?.call(target, 'process.execve is an experimental feature and might change at any time', 'ExperimentalWarning')
    throw unsupported('Calling process.execve')
  }

  const umask = target.umask as () => number
  target.umask = function wrappedUmask (mask?: unknown): number {
    if (mask !== undefined) throw unsupported('Setting process.umask()')
    return umask()
  }

  // `report.getReport().header.threadId` is the thread's own id in Node.
  const report = target.report as Reporting | undefined
  const getReport = report?.getReport
  if (report !== undefined && getReport !== undefined) {
    report.getReport = (err) => {
      const document = getReport.call(report, err)
      if (document.header !== undefined) document.header.threadId = threadId
      return document
    }
  }
}
