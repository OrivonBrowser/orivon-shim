// `--unhandled-rejections=<mode>` of a child or a thread, from its `execArgv` or its `NODE_OPTIONS`: what a promise
// nobody handled does there, as Node 24's lib/internal/process/promises.js does it.

const MODES = ['strict', 'warn', 'none', 'throw', 'warn-with-error-code'] as const

export type RejectionMode = typeof MODES[number]

/** The mode asked for, the command line over `NODE_OPTIONS` and the last flag over the ones before; undefined for a value Node does not have. */
export function rejectionMode (execArgv: readonly string[], nodeOptions = ''): RejectionMode | undefined {
  const args = [...nodeOptions.split(/\s+/), ...execArgv]
  let asked = 'throw'
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!
    const equals = arg.indexOf('=')
    // Node takes `_` for `-` in a flag's name.
    if ((equals === -1 ? arg : arg.slice(0, equals)).replace(/_/g, '-') !== '--unhandled-rejections') continue
    asked = equals === -1 ? args[++at] ?? '' : arg.slice(equals + 1)
  }
  return (MODES as readonly string[]).includes(asked) ? asked as RejectionMode : undefined
}

export interface RejectingProcess {
  exitCode?: number | string | null | undefined
  emit: (event: 'unhandledRejection', reason: unknown, promise: unknown) => boolean
  emitWarning: (message: string, type: string) => void
}

function unhandledError (reason: unknown): Error {
  const shown = typeof reason === 'object' && reason !== null ? `#<${reason.constructor?.name ?? 'Object'}>` : String(reason)
  const error = new Error('This error originated either by throwing inside of an async function without a catch block, or by rejecting a ' +
    `promise which was not handled with .catch(). The promise rejected with the reason "${shown}".`)
  error.name = 'UnhandledPromiseRejection'
  return Object.assign(error, { code: 'ERR_UNHANDLED_REJECTION' })
}

/**
 * What one child does with each rejection. `crash` raises an uncaught exception and answers whether a listener took
 * it; one nobody took has ended the child.
 */
export function rejectionHandler (mode: RejectionMode, proc: RejectingProcess, crash: (error: unknown, fromPromise: boolean) => boolean): (reason: unknown, promise: unknown) => void {
  let id = 0
  const emit = (reason: unknown, promise: unknown): boolean => {
    try {
      return proc.emit('unhandledRejection', reason, promise)
    } catch (error) {
      crash(error, false)
      return true
    }
  }
  const raise = (reason: unknown): boolean => crash(reason instanceof Error ? reason : unhandledError(reason), true)
  const warn = (reason: unknown): void => {
    let text: string
    try {
      text = reason instanceof Error ? String(reason.stack) : String(reason)
    } catch {
      text = Object.prototype.toString.call(reason)
    }
    proc.emitWarning(text, 'UnhandledPromiseRejectionWarning')
    proc.emitWarning('Unhandled promise rejection. This error originated either by throwing inside of an async function without a catch block, ' +
      'or by rejecting a promise which was not handled with .catch(). To terminate the node process on unhandled promise rejection, use the CLI ' +
      `flag \`--unhandled-rejections=strict\` (see https://nodejs.org/api/cli.html#cli_unhandled_rejections_mode). (rejection id: ${id})`, 'UnhandledPromiseRejectionWarning')
  }
  return (reason, promise) => {
    id++
    if (mode === 'strict') {
      if (raise(reason) && !emit(reason, promise)) warn(reason)
      return
    }
    const handled = emit(reason, promise)
    if (mode === 'warn') warn(reason)
    else if (mode === 'warn-with-error-code') {
      if (handled) return
      warn(reason)
      proc.exitCode = 1
    } else if (mode === 'throw' && !handled) raise(reason)
  }
}
