// What a test file run in a thread sends the run that started it: its events, the text on its stderr and, at the end,
// its exit code. An error inside an event is made into plain data for the trip and back again, as Node's
// `internal/error_serdes` does across the pipe of its child processes.

import { inspect } from 'util'

export type FromFile =
  | { type: 'event', event: { type: string, data: any } }
  | { type: 'stderr', message: string }
  | { type: 'done', code: number }

interface SerializedError { $error: string, props: Record<string, unknown> }

const CONSTRUCTORS: Record<string, ErrorConstructor> = { Error, TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError }

function cloneable (value: unknown): boolean {
  try {
    structuredClone(value)
    return true
  } catch {
    return false
  }
}

/** `value` as something a message can carry: an error's own members (its cause among them), and anything else as it is. */
export function serializeValue (value: unknown, seen = new Set<unknown>()): unknown {
  if (value instanceof Error) {
    if (seen.has(value)) return undefined
    seen.add(value)
    const props: Record<string, unknown> = { message: value.message, stack: value.stack }
    if (value.name !== Object.getPrototypeOf(value)?.name) props.name = value.name
    for (const key of new Set([...Object.keys(value), 'cause'])) {
      if (!(key in value)) continue
      props[key] = serializeValue((value as unknown as Record<string, unknown>)[key], seen)
    }
    const kind = Object.keys(CONSTRUCTORS).find((name) => Object.getPrototypeOf(value) === (CONSTRUCTORS[name] as ErrorConstructor).prototype)
    return { $error: kind ?? 'Error', props } satisfies SerializedError
  }
  return cloneable(value) ? value : inspect(value)
}

export function deserializeValue (value: unknown): unknown {
  if (typeof value !== 'object' || value === null || typeof (value as SerializedError).$error !== 'string') return value
  const { $error, props } = value as SerializedError
  const Constructor = CONSTRUCTORS[$error] ?? Error
  const error = new Constructor(props.message as string)
  for (const [key, member] of Object.entries(props)) {
    // orivon:locked-global -- the properties of an Error rebuilt from the test file's report
    Object.defineProperty(error, key, { value: deserializeValue(member), writable: true, configurable: true, enumerable: key !== 'message' && key !== 'stack' })
  }
  return error
}

/** An event as it is posted: the error in its details serialized. */
export function serializeEvent (event: { type: string, data: any }): { type: string, data: any } {
  const data = { ...event.data }
  if (data.details !== undefined) {
    data.details = { ...data.details }
    if (data.details.error !== undefined) data.details.error = serializeValue(data.details.error)
  }
  return { type: event.type, data }
}
