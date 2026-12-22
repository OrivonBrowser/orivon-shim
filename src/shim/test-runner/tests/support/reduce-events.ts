// What a run's events say, without what differs between runs: durations, locations and stacks go, the rest stays.
// Written so Node can load it as it is (no type syntax beyond annotations), because the fixtures are recorded by
// running Node's own `node:test` over the same scenarios and reduced with this file.

export interface ReducedError {
  name: string
  code?: string
  failureType?: string
  message: string
  cause?: ReducedError | string
}

export function reduceError (error: any): ReducedError | undefined {
  if (error === undefined || error === null) return undefined
  if (typeof error !== 'object') return { name: typeof error, message: String(error) }
  const reduced: ReducedError = { name: String(error.name), message: String(error.message) }
  if (error.code !== undefined) reduced.code = error.code
  if (error.failureType !== undefined) reduced.failureType = String(error.failureType)
  if (error.cause !== undefined) reduced.cause = error.cause instanceof Error || typeof error.cause === 'object' ? reduceError(error.cause) as ReducedError : String(error.cause)
  return reduced
}

/** One event as `{ type, ...fields }`, fields in a fixed order, never a duration, a path or a stack. */
export function reduceEvent (event: { type: string, data: any }): Record<string, unknown> {
  const { type, data } = event
  const out: Record<string, unknown> = { type }
  for (const key of ['nesting', 'name', 'testNumber', 'count', 'level', 'skip', 'todo', 'success']) {
    if (data[key] !== undefined) out[key] = data[key]
  }
  if (type === 'test:diagnostic') out.message = /^duration_ms /.test(data.message) ? 'duration_ms' : data.message
  if (data.type !== undefined) out.kind = data.type
  if (data.details !== undefined) {
    out.detailsType = data.details.type
    if (data.details.passed !== undefined) out.passed = data.details.passed
    const error = reduceError(data.details.error)
    if (error !== undefined) out.error = error
  }
  if (type === 'test:summary') out.counts = data.counts
  return out
}

export function reduceEvents (events: Array<{ type: string, data: any }>): Array<Record<string, unknown>> {
  return events.map(reduceEvent)
}
