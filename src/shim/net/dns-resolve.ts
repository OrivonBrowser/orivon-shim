// `dns.resolve4`, `dns.resolve6` and `dns.resolve` for the address records, in their callback and promise forms.
//
// The browser has no DNS client an app can address: `orivon.net.lookup` is the one question it answers, and it answers
// with the addresses of both families in the resolver's order. So a query for A records asks it for the name and keeps
// the IPv4 addresses, one for AAAA keeps the IPv6 ones, and the failures are Node's: a name that does not exist is
// `ENOTFOUND`, one that exists with no address of the family is `ENODATA`, a name that cannot be a name is
// `EBADNAME`, each worded `queryA ENOTFOUND example.test` with `syscall` `queryA` or `queryAaaa` and the `hostname`.
// What the answer lacks is the time to live: `ttl: true` gives `ttl: 0`, which is what Node's own resolver gives for
// an answer that came from a hosts file, and tells a cache to ask again. The record types that need a DNS client
// (MX, TXT, SRV, ...) stay refused by name in `dns.ts`; `resolve` takes the two it can answer.

import { invalidArgType } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { isOrivonError, toNodeError } from '../node-errors.js'
import type { NodeShapedError } from '../node-errors.js'
import { fromEventLoop } from '../uncaught.js'
import type { OrivonError } from '../../contracts/errors.js'
import { invalidArgValue } from './dns-args.js'
import { brokerAddresses } from './dns-broker.js'
import { ERROR_CODES } from './dns-constants.js'
import { isIP } from './isip.js'

/** The `ttl` of an answer asked for with `{ ttl: true }`: the lookup gives no time to live, so none is claimed. */
export const ANSWER_TTL = 0

export type AddressRecord = { address: string, ttl: number }
export type AddressRecords = string[] | AddressRecord[]

type Family = 4 | 6

/** What one of the two queries is called, which family of the lookup's answer it keeps, and what `localhost` is. */
const QUERIES: Readonly<Record<Family, { readonly syscall: string, readonly bound: string, readonly kept: 'IPv4' | 'IPv6', readonly loopback: string }>> = {
  4: { syscall: 'queryA', bound: 'bound queryA', kept: 'IPv4', loopback: '127.0.0.1' },
  6: { syscall: 'queryAaaa', bound: 'bound queryAaaa', kept: 'IPv6', loopback: '::1' }
}

/** The record types `dns.resolve` knows by name; it answers `A` and `AAAA`. */
const RECORD_TYPES: readonly string[] = ['ANY', 'A', 'AAAA', 'CAA', 'CNAME', 'MX', 'NAPTR', 'NS', 'PTR', 'SOA', 'SRV', 'TLSA', 'TXT']

/** The error codes of Node's resolver, which the browser may name in `platformCode`. */
const RESOLVER_CODES: ReadonlySet<string> = new Set(Object.values(ERROR_CODES))

/** An error of Node's resolver: `queryA ENOTFOUND example.test`, with `errno` present and `undefined`, as Node's has it, and no `hostname` for an empty name. */
function queryError (code: string, syscall: string, name: string, orivonCode?: string): NodeShapedError {
  const error = Object.assign(new Error(`${syscall} ${code}${name === '' ? '' : ` ${name}`}`), { errno: undefined, code, syscall }) as unknown as NodeShapedError
  if (name !== '') error.hostname = name
  if (orivonCode !== undefined) (error as { orivonCode: string }).orivonCode = orivonCode
  return error
}

/** The code of Node's resolver a failure of the browser's lookup reads as. */
function resolverCode (error: OrivonError): string {
  if (error.platformCode !== undefined && RESOLVER_CODES.has(error.platformCode)) return error.platformCode
  if (error.code === 'timeout') return 'ETIMEOUT'
  return error.code === 'unreachable' ? 'ENOTFOUND' : 'ESERVFAIL'
}

/** What a failed lookup is to a caller of `resolve4`: a refusal stays `denied`, every other failure is a code of Node's resolver. */
function failure (error: unknown, syscall: string, name: string): Error {
  if (isOrivonError(error) && error.code !== 'denied') return queryError(resolverCode(error), syscall, name, error.code)
  return toNodeError(error, { syscall, hostname: name })
}

/** Whether a resolver would refuse the text before it asked anybody: an empty label, a label past 63 characters, a name past 255, a space. */
function isBadName (name: string): boolean {
  if (name.length > 255 || /\s/.test(name)) return true
  return (name.endsWith('.') ? name.slice(0, -1) : name).split('.').some((label) => label === '' || label.length > 63)
}

/** `localhost` and every name under it answer loopback in Node without a question to a server. */
function isLocalhost (name: string): boolean {
  const lower = (name.endsWith('.') ? name.slice(0, -1) : name).toLowerCase()
  return lower === 'localhost' || lower.endsWith('.localhost')
}

function records (addresses: readonly string[], ttl: boolean): AddressRecords {
  return ttl ? addresses.map((address) => ({ address, ttl: ANSWER_TTL })) : [...addresses]
}

/** The addresses of `family` the name has, or the failure Node gives where it has none. */
async function query (name: string, family: Family, ttl: boolean): Promise<AddressRecords> {
  const { syscall, kept, loopback } = QUERIES[family]
  if (name === '' || name === '.') throw queryError('ENODATA', syscall, name)
  const literal = isIP(name)
  if (literal === 6 || isBadName(name)) throw queryError('EBADNAME', syscall, name)
  if (literal === 4) throw queryError('ENOTFOUND', syscall, name)
  if (isLocalhost(name)) return records([loopback], ttl)
  let found: readonly { address: string, family: 'IPv4' | 'IPv6' }[]
  try {
    found = await brokerAddresses(name.endsWith('.') ? name.slice(0, -1) : name, syscall)
  } catch (error) {
    throw failure(error, syscall, name)
  }
  if (found.length === 0) throw queryError('ENOTFOUND', syscall, name)
  const answer = found.filter((entry) => entry.family === kept).map((entry) => entry.address)
  if (answer.length === 0) throw queryError('ENODATA', syscall, name)
  return records(answer, ttl)
}

function validateName (name: unknown): asserts name is string {
  if (typeof name !== 'string') throw invalidArgType('name', 'of type string', name)
}

function validateCallback (callback: unknown): asserts callback is (error: Error | null, records?: AddressRecords) => void {
  if (typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
}

/** Node reads `options.ttl` of whatever it is given. */
function wantsTtl (options: unknown): boolean {
  return Boolean((options as { ttl?: unknown } | null | undefined)?.ttl)
}

/** `fn` named and measured as Node's: what an app reads off `dns.resolve4` is `bound queryA`, with two parameters. */
function asNodeFunction<F extends (...args: never[]) => unknown> (fn: F, name: string, length: number): F {
  Object.defineProperty(fn, 'name', { value: name, configurable: true })
  Object.defineProperty(fn, 'length', { value: length, configurable: true })
  return fn
}

/** `resolve4(name[, options], callback)`, `resolve6` alike: the callback gets `(null, records)`, or the error alone. */
function withCallback (family: Family): (...args: unknown[]) => void {
  return asNodeFunction((...args: unknown[]): void => {
    const [name] = args
    const withOptions = args.length > 2
    const callback = withOptions ? args[2] : args[1]
    validateName(name)
    validateCallback(callback)
    query(name, family, wantsTtl(withOptions ? args[1] : undefined)).then(
      (answer) => { fromEventLoop(() => { callback(null, answer) }) },
      (error: unknown) => { fromEventLoop(() => { (callback as (error: unknown) => void)(error) }) }
    )
  }, QUERIES[family].bound, 2)
}

/** `promises.resolve4(name[, options])`, `promises.resolve6` alike: a name that is not a string throws, every other failure rejects. */
function withPromise (family: Family): (name: unknown, options?: unknown) => Promise<AddressRecords> {
  return asNodeFunction((name: unknown, options?: unknown): Promise<AddressRecords> => {
    validateName(name)
    return query(name, family, wantsTtl(options))
  }, QUERIES[family].bound, 2)
}

export const resolve4 = withCallback(4)
export const resolve6 = withCallback(6)
export const resolve4Promise = withPromise(4)
export const resolve6Promise = withPromise(6)

/** A record type `resolve` has no answer for: a name Node knows is refused by name, any other is Node's `ERR_INVALID_ARG_VALUE`. */
function unanswered (type: string): Error {
  if (!RECORD_TYPES.includes(type)) return invalidArgValue('rrtype', 'is invalid', type)
  return refuseShim(
    'dns.resolve', 'unimplemented',
    `dns.resolve of ${type} records is real Node dns surface this shim has not implemented and has not decided ` +
    'whether it will; only A and AAAA records are answered, as dns.resolve4 and dns.resolve6 answer them.'
  )
}

/** `resolve(name[, rrtype], callback)`: `A` (the default) and `AAAA` through the two functions above. */
export const resolve = asNodeFunction((...args: unknown[]): void => {
  const [name, rrtype] = args
  if (typeof rrtype !== 'string' && typeof rrtype !== 'function') throw invalidArgType('rrtype', 'of type string', rrtype)
  const type = typeof rrtype === 'function' ? 'A' : rrtype
  const callback = typeof rrtype === 'function' ? rrtype : args[2]
  if (type === 'A') resolve4(name, callback)
  else if (type === 'AAAA') resolve6(name, callback)
  else throw unanswered(type)
}, 'bound resolve', 3)

/** `promises.resolve(name[, rrtype])`. */
export const resolvePromise = asNodeFunction((name: unknown, rrtype: unknown = 'A'): Promise<AddressRecords> => {
  validateName(name)
  if (typeof rrtype !== 'string') throw invalidArgType('rrtype', 'of type string', rrtype)
  if (rrtype === 'A') return resolve4Promise(name)
  if (rrtype === 'AAAA') return resolve6Promise(name)
  throw unanswered(rrtype)
}, 'bound resolve', 2)
