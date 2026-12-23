// The address records over the browser's lookup: what `resolve4`, `resolve6` and `resolve` of `A` and `AAAA` answer for a
// resolver that no server was set on (dns-resolver.ts sends the query to the servers when one was).
//
// Where the browser resolves record types (dns-browser.ts) that is asked first. Otherwise, and for a name it does not
// answer, `orivon.net.lookup` is the question: it answers with the addresses of both families in the resolver's order.
// So a query for A records asks it for the name and keeps
// the IPv4 addresses, one for AAAA keeps the IPv6 ones, and the failures are Node's: a name that does not exist is
// `ENOTFOUND`, one that exists with no address of the family is `ENODATA`, a name that cannot be a name is
// `EBADNAME`, each worded `queryA ENOTFOUND example.test` with `syscall` `queryA` or `queryAaaa` and the `hostname`.
// What the answer lacks is the time to live: `ttl: true` gives `ttl: 0`, which is what Node's own resolver gives for
// an answer that came from a hosts file, and tells a cache to ask again.

import { brokerAddresses } from './dns-broker.js'
import { isBadName, lookupFailure, queryError } from './dns-errors.js'
import { isIP } from './isip.js'

/** The `ttl` of an answer asked for with `{ ttl: true }`: the lookup gives no time to live, so none is claimed. */
export const ANSWER_TTL = 0

export type AddressRecord = { address: string, ttl: number }
export type AddressRecords = string[] | AddressRecord[]

export type Family = 4 | 6

/** What one of the two queries is called, which family of the lookup's answer it keeps, and what `localhost` is. */
export const ADDRESS_QUERIES: Readonly<Record<Family, { readonly syscall: string, readonly kept: 'IPv4' | 'IPv6', readonly loopback: string }>> = {
  4: { syscall: 'queryA', kept: 'IPv4', loopback: '127.0.0.1' },
  6: { syscall: 'queryAaaa', kept: 'IPv6', loopback: '::1' }
}

/** `localhost` and every name under it answer loopback in Node without a question to a server. */
function isLocalhost (name: string): boolean {
  const lower = (name.endsWith('.') ? name.slice(0, -1) : name).toLowerCase()
  return lower === 'localhost' || lower.endsWith('.localhost')
}

function records (addresses: readonly string[], ttl: boolean): AddressRecords {
  return ttl ? addresses.map((address) => ({ address, ttl: ANSWER_TTL })) : [...addresses]
}

/**
 * The addresses of `family` the name has, or the failure Node gives where it has none. `viaDns` is asked first for a name
 * that passes Node's checks, and answers `undefined` where the lookup is to answer.
 */
export async function lookupAddresses (name: string, family: Family, ttl: boolean, viaDns?: () => Promise<AddressRecords | undefined>): Promise<AddressRecords> {
  const { syscall, kept, loopback } = ADDRESS_QUERIES[family]
  if (name === '' || name === '.') throw queryError('ENODATA', syscall, name)
  const literal = isIP(name)
  if (literal === 6 || isBadName(name)) throw queryError('EBADNAME', syscall, name)
  if (literal === 4) throw queryError('ENOTFOUND', syscall, name)
  if (isLocalhost(name)) return records([loopback], ttl)
  const asked = await viaDns?.()
  if (asked !== undefined) return asked
  let found: readonly { address: string, family: 'IPv4' | 'IPv6' }[]
  try {
    found = await brokerAddresses(name.endsWith('.') ? name.slice(0, -1) : name, syscall)
  } catch (error) {
    throw lookupFailure(error, syscall, name)
  }
  if (found.length === 0) throw queryError('ENOTFOUND', syscall, name)
  const answer = found.filter((entry) => entry.family === kept).map((entry) => entry.address)
  if (answer.length === 0) throw queryError('ENODATA', syscall, name)
  return records(answer, ttl)
}
