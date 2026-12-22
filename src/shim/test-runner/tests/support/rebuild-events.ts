// Events recorded as JSON (errors as `{ $error: true, name, message, stack, ... }`) back into events whose errors are
// the shim's: `TestFailureError` for the runner's failures, plain `Error` objects carrying the recorded own properties
// in the recorded order for everything else, so a reporter inspects them as Node's reporters inspected Node's.

import { TestFailureError } from '../../errors.js'

export function rebuild (value: any): any {
  if (value === null || typeof value !== 'object') return value
  if (value.$bigint !== undefined) return BigInt(value.$bigint)
  if (Array.isArray(value)) return value.map(rebuild)
  if (value.$error === true) {
    let error: any
    if (value.code === 'ERR_TEST_FAILURE') {
      error = new TestFailureError(value.cause !== undefined ? rebuild(value.cause) : value.message, value.failureType)
    } else {
      const Class = (globalThis as any)[value.name] ?? Error
      error = new Class(value.message)
      if (error.name !== value.name) Object.defineProperty(error, 'name', { value: value.name, configurable: true, writable: true })
      for (const key of ['generatedMessage', 'code', 'actual', 'expected', 'operator', 'diff']) {
        if (value[key] !== undefined) error[key] = rebuild(value[key])
      }
    }
    error.stack = value.stack
    return error
  }
  const rebuilt: Record<string, unknown> = {}
  for (const key of Object.keys(value)) rebuilt[key] = rebuild(value[key])
  return rebuilt
}
