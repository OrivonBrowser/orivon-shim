// The two messages of a signal across a fork's channel. A Worker cannot be sent
// a signal, so the parent sends one as an internal message to a child that
// said it listens for it (child-signals-install.ts, worker/runtime-fork.ts), and ends any
// other child at once, as the operating system does for a process with no handler.

/** Signals a program can handle; SIGKILL and SIGSTOP never reach a listener. */
export const HANDLED_SIGNALS: readonly string[] = ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGUSR2', 'SIGBREAK']

export const SIGNAL_REPORT = 'NODE_ORIVON_SIGNALS'
export const SIGNAL_DELIVERY = 'NODE_ORIVON_SIGNAL'

export interface SignalReport { readonly cmd: typeof SIGNAL_REPORT, readonly signal: string, readonly listening: boolean }

export function isSignalReport (message: unknown): message is SignalReport {
  return typeof message === 'object' && message !== null && (message as { cmd?: unknown }).cmd === SIGNAL_REPORT
}

export function isSignalDelivery (message: unknown): message is { readonly cmd: typeof SIGNAL_DELIVERY, readonly signal: string } {
  const { cmd, signal } = (message ?? {}) as { cmd?: unknown, signal?: unknown }
  return cmd === SIGNAL_DELIVERY && typeof signal === 'string'
}

export function signalMessage (signal: string): { readonly cmd: typeof SIGNAL_DELIVERY, readonly signal: string } {
  return { cmd: SIGNAL_DELIVERY, signal }
}

interface ForkedProcess {
  send?: (message: unknown) => unknown
  connected?: boolean
  emit: (event: string | symbol, ...args: unknown[]) => unknown
  on: (event: string, listener: (event: unknown) => void) => unknown
  listenerCount: (event: string) => number
}

const INSTALLED = Symbol.for('orivon.child_process.signals')

/**
 * Gives a forked child's `process` the child's half: it listens through nothing
 * but 'newListener' and 'removeListener', so it holds no message back.
 * `post` carries a report over the parent channel itself, so a child with no IPC
 * channel of its own, or one that left it, is still heard; without it the report
 * goes through `process.send`, while that channel is open.
 */
export function installSignals (processObject: unknown, post?: (report: SignalReport) => void): void {
  const proc = processObject as (ForkedProcess & Record<symbol, unknown>) | undefined
  if (proc === undefined || proc[INSTALLED] === true || (post === undefined && (typeof proc.send !== 'function' || proc.connected !== true))) return
  proc[INSTALLED] = true
  const send = proc.send
  const report = (signal: string, listening: boolean): void => {
    const message: SignalReport = { cmd: SIGNAL_REPORT, signal, listening }
    if (post !== undefined) post(message)
    else if (proc.connected === true) send!.call(proc, message)
  }
  // With `post`, the runtime hands over the parent's signals itself; without it they come in among the messages.
  if (post === undefined) {
    const emit = proc.emit
    proc.emit = function (event: string | symbol, ...args: unknown[]): unknown {
      const message = args[0]
      if (event === 'internalMessage' && isSignalDelivery(message)) return emit.call(proc, message.signal, message.signal)
      return emit.call(proc, event, ...args)
    }
  }
  // 'newListener' comes before the listener is added, 'removeListener' after it is gone.
  for (const [change, listening] of [['newListener', true], ['removeListener', false]] as const) {
    proc.on(change, (event) => {
      if (HANDLED_SIGNALS.includes(event as string) && proc.listenerCount(event as string) === 0) report(event as string, listening)
    })
  }
}
