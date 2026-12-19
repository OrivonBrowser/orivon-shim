// `DatabaseSync#setAuthorizer`: SQLite asks a callback, while it prepares a
// statement, whether each step the statement would take is allowed.

import { sqliteError } from './errors.js'
import type { DatabaseState } from './statement.js'

const SQLITE_DENY = 1
const SQLITE_IGNORE = 2
const INT32_MIN = -(2 ** 31)
const INT32_MAX = 2 ** 31 - 1

export type AuthorizerCallback = (action: number, arg1: string | null, arg2: string | null, database: string | null, trigger: string | null) => unknown

/** Whether `value` is a number V8 holds as a 32-bit integer: a whole number in range, and not minus zero. */
function isInt32 (value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= INT32_MIN && value <= INT32_MAX && !Object.is(value, -0)
}

/** Installs `callback` on the connection in place of the one before it, or removes the authorizer for `null`. */
export function setAuthorizer (database: DatabaseState, callback: AuthorizerCallback | null): void {
  const { sqlite3 } = database
  const { wasm } = sqlite3
  let pointer = 0
  if (callback !== null) {
    const text = (address: number): string | null => address === 0 ? null : wasm.cstrToJs(address)
    // An exception, or an answer that is not a code, makes SQLite refuse the statement; the call that prepares it throws what went wrong.
    pointer = wasm.installFunction('i(pipppp)', (_userData: number, action: number, arg1: number, arg2: number, name: number, trigger: number): number => {
      database.running++
      try {
        const answer = Reflect.apply(callback, undefined, [action, text(arg1), text(arg2), text(name), text(trigger)]) as unknown
        if (!isInt32(answer)) throw new TypeError('Authorizer callback must return an integer authorization code')
        if (answer < 0 || answer > SQLITE_IGNORE) throw new RangeError('Authorizer callback returned a invalid authorization code')
        return answer
      } catch (error) {
        database.thrown ??= { error }
        return SQLITE_DENY
      } finally {
        database.running--
      }
    })
  }
  const rc = wasm.exports.sqlite3_set_authorizer(database.pointer, pointer, 0)
  if (rc !== 0) {
    if (pointer !== 0) wasm.uninstallFunction(pointer)
    throw sqliteError(sqlite3, database.pointer)
  }
  if (database.authorizer !== undefined) wasm.uninstallFunction(database.authorizer)
  database.authorizer = pointer === 0 ? undefined : pointer
}
