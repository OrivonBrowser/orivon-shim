// What the tests of the page's `events` read of a value, shared by the files that hold it to Node 24.11.1.

/**
 * The first line of an error's stack as Node writes it. Vitest installs an `Error.prepareStackTrace` that rewrites the
 * header as `name: message`, which drops the `[code]` Node adds to its own errors' stacks, so the stack of an error
 * not yet read is read with the hook out of the way, as `node` itself reads it.
 */
function stackHead (error: Error): string {
  const holder = Error as { prepareStackTrace?: unknown }
  const hook = holder.prepareStackTrace
  holder.prepareStackTrace = undefined
  try { return String(error.stack).split('\n')[0] as string } finally { holder.prepareStackTrace = hook }
}

/** What an app can read of a thrown value. */
export function seen (value: unknown): unknown {
  if (!(value instanceof Error)) return { notAnError: value }
  const error = value as Error & { code?: string, context?: unknown, cause?: unknown }
  return {
    name: error.name,
    code: error.code,
    message: error.message,
    string: String(error),
    head: stackHead(error),
    ctor: error.constructor.name,
    proto: Object.getPrototypeOf(Object.getPrototypeOf(error)) === Error.prototype || Object.getPrototypeOf(error) === Error.prototype || Object.getPrototypeOf(error) === TypeError.prototype || Object.getPrototypeOf(error) === RangeError.prototype ? 'error' : 'other',
    isTypeError: error instanceof TypeError,
    isRangeError: error instanceof RangeError,
    own: Object.getOwnPropertyNames(error).sort(),
    context: error.context,
    cause: error.cause instanceof Error ? ['error', error.cause.name, error.cause.message] : error.cause
  }
}

export function attempt (run: () => unknown): unknown {
  try { return { returned: run() } } catch (error) { return { threw: seen(error) } }
}
