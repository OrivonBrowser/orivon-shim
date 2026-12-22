// The `crypto` calls that configure OpenSSL itself: FIPS mode, engines and the secure heap. A page has no OpenSSL, so
// each answers as a Node that has none of the three set up: FIPS is off, no engine exists, and the secure heap is
// empty. What that Node does that a page cannot is the one refused call: `setFips(true)`.

import { invalidArgType } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'

/** FIPS mode is off: the page's crypto is JavaScript, no validated module. */
export function getFips (): 0 | 1 {
  return 0
}

/** Turning FIPS mode on is refused by name, since a mode it could not honour would be a false claim; turning it off, when it is off, changes nothing. */
export function setFips (bool?: unknown): void {
  if (bool) {
    throw refuseShim(
      'crypto.setFips', 'not-applicable',
      'crypto.setFips(true) cannot turn FIPS mode on: the crypto a page has is JavaScript, not a FIPS-validated module.'
    )
  }
}

/** No engine can be loaded in a page, so every id is one OpenSSL does not know, as it is for a Node with no such engine. */
export function setEngine (id: unknown, flags?: unknown): never {
  if (typeof id !== 'string') throw invalidArgType('id', 'of type string', id)
  if (flags && typeof flags !== 'number') throw invalidArgType('flags', 'of type number', flags)
  throw codedError(Error, 'ERR_CRYPTO_ENGINE_UNKNOWN', `Engine "${id}" was not found`)
}

/** The numbers Node reports with no secure heap: nothing reserved, nothing used, so no utilization to speak of. */
export function secureHeapUsed (): { total: number, used: number, utilization: number, min: number } {
  return { total: 0, used: 0, utilization: NaN, min: 2 }
}
