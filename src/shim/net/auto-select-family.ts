// The two process-wide defaults of `net`'s address-family auto-selection, and Node's checks on their values.
//
// Node's `connect` tries a host's addresses one after another and starts the next after a short wait
// (`autoSelectFamilyAttemptTimeout`); the four functions below set and read what a connect that names neither option
// uses. The shim keeps them as Node does and `connect-lookup.ts` reads them where it dials addresses it resolved
// itself. A host the browser resolves (a connect with no `lookup` and no `family`) is dialled by the browser, which
// picks the address itself, so the defaults change nothing for it.

import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'

const MAX_INT32 = 2 ** 31 - 1

/** Node's floor for an attempt timeout: a smaller value is raised to it, not refused. */
const MIN_ATTEMPT_TIMEOUT_MS = 10

let autoSelectFamily = true
let attemptTimeoutMs = 250

/** `validateInt32(value, name, min)`: a number, an integer, within `min` and 2^31 - 1, each with Node's words. */
function checkInt32 (value: unknown, fail: (expected: string, value: unknown) => Error, name: string, min: number): number {
  if (typeof value !== 'number') throw fail('of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(name, 'an integer', value)
  if (value < min || value > MAX_INT32) throw outOfRangeError(name, `>= ${min} && <= ${MAX_INT32}`, value)
  return value
}

/** An attempt timeout as Node reads it from a connect's options: refused when it is not an integer of at least 1, raised to 10. */
export function attemptTimeoutOption (value: unknown): number {
  const timeout = checkInt32(value, (expected, received) => invalidOption('autoSelectFamilyAttemptTimeout', expected, received),
    'options.autoSelectFamilyAttemptTimeout', 1)
  return Math.max(timeout, MIN_ATTEMPT_TIMEOUT_MS)
}

/** `net.getDefaultAutoSelectFamily()`: whether a connect tries every address of a host, `true` until set. */
export function getDefaultAutoSelectFamily (): boolean {
  return autoSelectFamily
}

/** `net.setDefaultAutoSelectFamily(value)`: a boolean, the new default of the `autoSelectFamily` option. */
export function setDefaultAutoSelectFamily (value: unknown): void {
  if (typeof value !== 'boolean') throw invalidArgType('value', 'of type boolean', value)
  autoSelectFamily = value
}

/** `net.getDefaultAutoSelectFamilyAttemptTimeout()`: the wait before the next address is tried, 250 ms until set. */
export function getDefaultAutoSelectFamilyAttemptTimeout (): number {
  return attemptTimeoutMs
}

/** `net.setDefaultAutoSelectFamilyAttemptTimeout(value)`: an integer from 1 to 2^31 - 1, raised to 10 when smaller. */
export function setDefaultAutoSelectFamilyAttemptTimeout (value: unknown): void {
  const timeout = checkInt32(value, (expected, received) => invalidArgType('value', expected, received), 'value', 1)
  attemptTimeoutMs = Math.max(timeout, MIN_ATTEMPT_TIMEOUT_MS)
}
