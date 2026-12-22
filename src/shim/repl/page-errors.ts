// What a line's code throws later, from a timer or a promise nobody handled. Node's REPL hears it through its domain and
// prints it. A page reports it as an `error` or `unhandledrejection` event of its own, and a domain cannot carry a
// native promise, so while a REPL is open it listens for both and takes the ones raised by code a REPL evaluated: the
// stack, or the event's file name, names the line as `REPL<n>`. Anything else is left to the page.

/** As much of a REPL as an error is given to. */
export interface ErrorSink {
  readonly _domain: { emit: (event: 'error', error: unknown) => unknown }
  once: (event: 'close', listener: () => void) => unknown
}

interface PageEvent { error?: unknown, reason?: unknown, filename?: unknown, preventDefault: () => void, stopImmediatePropagation?: () => void }

interface PageTarget {
  addEventListener?: (type: string, listener: (event: PageEvent) => void, capture: boolean) => void
  removeEventListener?: (type: string, listener: (event: PageEvent) => void, capture: boolean) => void
}

const lines = new Map<string, ErrorSink>()
const open = new Set<ErrorSink>()

const LINE = /(?<![\w$])REPL\d+(?=:\d+)/

/** The line that raised `event`, by the name its code was evaluated under. */
function lineOf (event: PageEvent, value: unknown): string | undefined {
  const stack = (value as { stack?: unknown } | null | undefined)?.stack
  const found = typeof stack === 'string' ? LINE.exec(stack)?.[0] : undefined
  return found ?? (typeof event.filename === 'string' && /^REPL\d+$/.test(event.filename) ? event.filename : undefined)
}

function take (event: PageEvent, value: unknown): void {
  const line = lineOf(event, value)
  const server = line === undefined ? undefined : lines.get(line)
  if (server === undefined || !open.has(server)) return
  event.preventDefault()
  // What a REPL took is not also the program's uncaught exception, as Node's domain takes it first.
  event.stopImmediatePropagation?.()
  server._domain.emit('error', value)
}

const onError = (event: PageEvent): void => { take(event, event.error) }
const onRejection = (event: PageEvent): void => { take(event, event.reason) }

/** Notes that `server` evaluates a line under `name`, and listens until it closes. */
export function evaluates (server: ErrorSink, name: string): void {
  lines.set(name, server)
  if (open.has(server)) return
  const target = globalThis as unknown as PageTarget
  if (open.size === 0) {
    target.addEventListener?.('error', onError, true)
    target.addEventListener?.('unhandledrejection', onRejection, true)
  }
  open.add(server)
  server.once('close', () => {
    open.delete(server)
    for (const [line, owner] of lines) if (owner === server) lines.delete(line)
    if (open.size > 0) return
    target.removeEventListener?.('error', onError, true)
    target.removeEventListener?.('unhandledrejection', onRejection, true)
  })
}
