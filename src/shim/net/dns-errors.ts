// What the resolver calls of `dns` share: the errors of Node's resolver, the checks a resolver makes before it asks
// anybody, and the way a function is named and measured as Node's is. The address calls over the browser's lookup
// (dns-resolve.ts) and the DNS client (dns-client.ts, dns-resolver.ts) word every failure alike through here.

import { invalidArgType } from '../arg-errors.js'
import { isOrivonError, toNodeError } from '../node-errors.js'
import type { NodeShapedError } from '../node-errors.js'
import type { OrivonError } from '../../contracts/errors.js'
import { ERROR_CODES } from './dns-constants.js'

/** The error codes of Node's resolver, which the browser may name in `platformCode`. */
const RESOLVER_CODES: ReadonlySet<string> = new Set(Object.values(ERROR_CODES))

/** An error of Node's resolver: `queryA ENOTFOUND example.test`, with `errno` present and `undefined`, as Node's has it, and no `hostname` for an empty name. */
export function queryError (code: string, syscall: string, name: string, orivonCode?: string): NodeShapedError {
  const error = Object.assign(new Error(`${syscall} ${code}${name === '' ? '' : ` ${name}`}`), { errno: undefined, code, syscall }) as unknown as NodeShapedError
  if (name !== '') error.hostname = name
  if (orivonCode !== undefined) (error as { orivonCode: string }).orivonCode = orivonCode
  return error
}

/** The code of Node's resolver a failure of the browser's lookup reads as. */
export function resolverCode (error: OrivonError): string {
  if (error.platformCode !== undefined && RESOLVER_CODES.has(error.platformCode)) return error.platformCode
  if (error.code === 'timeout') return 'ETIMEOUT'
  return error.code === 'unreachable' ? 'ENOTFOUND' : 'ESERVFAIL'
}

/** What a failed lookup is to a caller of `resolve4`: a refusal stays `denied`, every other failure is a code of Node's resolver. */
export function lookupFailure (error: unknown, syscall: string, name: string): Error {
  if (isOrivonError(error) && error.code !== 'denied') return queryError(resolverCode(error), syscall, name, error.code)
  return toNodeError(error, { syscall, hostname: name })
}

/** Whether a resolver would refuse the text before it asked anybody: an empty label, a label past 63 characters, a name past 255, a space. */
export function isBadName (name: string): boolean {
  if (name.length > 255 || /\s/.test(name)) return true
  return (name.endsWith('.') ? name.slice(0, -1) : name).split('.').some((label) => label === '' || label.length > 63)
}

/** `fn` named and measured as Node's: what an app reads off `dns.resolve4` is `bound queryA`, with two parameters. */
export function asNodeFunction<F extends (...args: never[]) => unknown> (fn: F, name: string, length: number): F {
  Object.defineProperty(fn, 'name', { value: name, configurable: true })
  Object.defineProperty(fn, 'length', { value: length, configurable: true })
  return fn
}

export function validateName (name: unknown): asserts name is string {
  if (typeof name !== 'string') throw invalidArgType('name', 'of type string', name)
}

export function validateCallback (callback: unknown): asserts callback is (...args: unknown[]) => void {
  if (typeof callback !== 'function') throw invalidArgType('callback', 'of type function', callback)
}

/** Node reads `options.ttl` of whatever it is given. */
export function wantsTtl (options: unknown): boolean {
  return Boolean((options as { ttl?: unknown } | null | undefined)?.ttl)
}
