// What a call did, in a form two calls can be compared by: the value it returned (bytes as hex, so a page `Buffer` and
// Node's agree), or the error it threw, by constructor, name, code and message. The crypto tests run the shim and
// Node's own `node:crypto` through the same call and ask for the same outcome.

export interface Outcome {
  returned?: unknown
  threw?: { constructor: string, name: string, code: unknown, message: string }
}

/** `value` as plain data: a byte array as `bytes:<hex>`, a number NaN or infinite as its name, an object by its own keys in order. */
export function plain (value: unknown): unknown {
  if (value instanceof Uint8Array) return `bytes:${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex')}`
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  if (typeof value === 'undefined') return '(undefined)'
  if (Array.isArray(value)) return value.map(plain)
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, plain(inner)]))
  return value
}

export function outcomeOf (run: () => unknown): Outcome {
  try {
    return { returned: plain(run()) }
  } catch (error) {
    const failure = error as { constructor: { name: string }, name: string, code?: unknown, message: string }
    return { threw: { constructor: failure.constructor.name, name: failure.name, code: failure.code, message: failure.message } }
  }
}
