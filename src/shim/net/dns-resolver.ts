// `dns.Resolver`, every `resolve<Type>`, `reverse` and `lookupService`, in Node's callback form and its promise form,
// and the default resolver the module's own functions (`dns.resolveMx`, `dns.getServers`, ...) are bound to.
//
// A `Resolver` is built as Node builds one (lib/internal/dns/utils.js, callback_resolver.js, promises.js): a base class
// holding the channel and the four methods every resolver has, and a subclass whose prototype carries one method per
// record type, each named as Node's (`queryMx`) and measured at two parameters. The channel (dns-client.ts) holds the
// servers, the timing options and the queries in flight. A resolver that no server was set on asks the browser
// (dns-browser.ts). In a browser that resolves no record types it answers `resolve4` and `resolve6` through the lookup
// (dns-resolve.ts) and every other type with `ECONNREFUSED`, which is what Node answers on a computer with no resolver
// (`UNKNOWN_ARES_ERROR` once an empty list was given, as Node's does); `reverse` and `lookupService` fail `ENOTFOUND`.

import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { fromEventLoop } from '../uncaught.js'
import { validatePort } from './args.js'
import { invalidArgValue } from './dns-args.js'
import { ANY_TYPES, answerPacket, browserFailure, browserRecords, browserResolves } from './dns-browser.js'
import { Channel, QueryFailure, isDenial } from './dns-client.js'
import type { ChannelOptions } from './dns-client.js'
import type { Packet } from 'dns-packet'
import type { DnsRecord } from '../../contracts/dns.js'
import { asNodeFunction, isBadName, queryError, validateCallback, validateName, wantsTtl } from './dns-errors.js'
import { BadResponseError, NoDataError, shapeAnswers } from './dns-records.js'
import { lookupAddresses } from './dns-resolve.js'
import type { AddressRecords } from './dns-resolve.js'
import { formatServer, parseServers } from './dns-servers.js'
import { serviceName } from './dns-services.js'
import { isIP } from './isip.js'

// ---------------------------------------------------------------------------------------------------------------------
// The options of a resolver

/** Node's validateInt32 / validateUint32 for an option: a number, an integer, in range. */
function validateOption (options: Record<string, unknown>, name: string, fallback: number, min: number, max: number): number {
  const value = name in options ? options[name] : undefined
  if (value === undefined) return fallback
  if (typeof value !== 'number') throw invalidOption(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(`options.${name}`, 'an integer', value)
  if (value < min || value > max) throw outOfRangeError(`options.${name}`, `>= ${String(min)} && <= ${String(max)}`, value)
  return value
}

/** `timeout`, `tries` and `maxTimeout` as Node validates them, in Node's order. */
function channelOptions (options: unknown): ChannelOptions {
  const given = { ...(options as object) } as Record<string, unknown>
  const timeout = validateOption(given, 'timeout', -1, -1, 2147483647)
  const tries = validateOption(given, 'tries', 4, 1, 2147483647)
  const maxTimeout = validateOption(given, 'maxTimeout', 0, 0, 4294967295)
  return { timeout, tries, maxTimeout }
}

// ---------------------------------------------------------------------------------------------------------------------
// One query

/** The code of Node's resolver for each rcode of a response that is a failure (c-ares: the others are read as an answer, or as no data). */
const RCODE_FAILURES: Readonly<Record<number, string>> = { 1: 'EFORMERR', 2: 'ESERVFAIL', 3: 'ENOTFOUND', 4: 'ENOTIMP', 5: 'EREFUSED' }

/** The characters of a name Node lets through to a server (IDNA's STD3 rules: letters, digits, `-`, `_`, `*`, `/` and the dot). */
const NAME_CHARACTERS = /^[A-Za-z0-9*_\-./]*$/

/** What the engine's own host parsing makes of a name with non-ASCII characters: lower case, NFKC, punycode. */
function idnaHost (name: string): string | undefined {
  try {
    return new URL(`http://${name}`).hostname
  } catch {
    return undefined
  }
}

/**
 * The name as it goes on the wire: lower case, no trailing dot, non-ASCII labels in punycode, `.` for the root (which an
 * empty name is), `\x` read as `x`. `undefined` for a name Node refuses with `EBADNAME`: a character outside the set a
 * host name has, an empty label, a label past 63 characters, a name past 255.
 */
function wireName (name: string): string | undefined {
  if (name === '' || name === '.') return '.'
  const unescaped = (name.endsWith('.') ? name.slice(0, -1) : name).replace(/\\([^.])/g, '$1')
  const ascii = unescaped.replace(/\P{ASCII}/gu, '')
  if (!NAME_CHARACTERS.test(ascii)) return undefined
  const plain = ascii.length === unescaped.length
  // The URL parser below would end the host at a `/` and ask for that shorter name.
  if (!plain && unescaped.includes('/')) return undefined
  const wire = plain ? unescaped.toLowerCase() : idnaHost(unescaped)
  if (wire === undefined || !NAME_CHARACTERS.test(wire) || isBadName(wire)) return undefined
  return wire
}

/** What a failed exchange is to the caller: Node's error worded for the call, or the browser's refusal as it came. */
function exchangeFailure (error: unknown, binding: string, hostname: string): unknown {
  return error instanceof QueryFailure ? queryError(error.code, binding, hostname) : error
}

/**
 * Asks `channel` for `rrtype` records of `wire`, and turns the response into Node's answer for the call `binding` made of
 * `hostname`: an array, or for `SOA` the one object. A response with no record of the type is `ENODATA`, one with a record
 * Node's resolver does not accept is `EBADRESP`.
 */
async function exchangeAndShape (channel: Channel, rrtype: string, wire: string, binding: string, hostname: string, ttl: boolean): Promise<unknown> {
  let packet
  try {
    packet = await channel.exchange(rrtype, wire)
  } catch (error) {
    throw exchangeFailure(error, binding, hostname)
  }
  const rcode = packet.flags & 15
  const failure = RCODE_FAILURES[rcode] ?? (rcode >= 12 ? 'ESERVFAIL' : undefined)
  if (failure !== undefined) throw queryError(failure, binding, hostname)
  return shaped(rrtype, packet, binding, hostname, ttl)
}

/** Node's answer for the records of a message, its errors worded for the call. */
function shaped (rrtype: string, packet: Packet, binding: string, hostname: string, ttl: boolean): unknown {
  try {
    return shapeAnswers(rrtype, packet, { ttl })
  } catch (error) {
    if (error instanceof NoDataError) throw queryError('ENODATA', binding, hostname)
    if (error instanceof BadResponseError) throw queryError('EBADRESP', binding, hostname)
    throw error
  }
}

/** Whether the browser is asked: a resolver the app never gave a list, in a browser that resolves record types. An empty list the app gave is its own. */
function asksBrowser (channel: Channel): boolean {
  return channel.servers.length === 0 && !channel.named && browserResolves()
}

/** The records of `rrtype` of `wire`, asked of the browser; `cancel` abandons the question. */
async function asked (channel: Channel, rrtype: string, wire: string): Promise<readonly DnsRecord[]> {
  return await channel.abandonable(async (signal) => await browserRecords(rrtype, wire, signal))
}

/** A failure of the browser's answer as the call's error. */
function browserError (error: unknown, binding: string, hostname: string): unknown {
  return error instanceof QueryFailure ? queryError(error.code, binding, hostname) : browserFailure(error, binding, hostname)
}

/** `resolve<Type>` of `wire` through the browser. */
async function browserAnswer (channel: Channel, rrtype: string, wire: string, binding: string, hostname: string, ttl: boolean): Promise<unknown> {
  if (rrtype === 'ANY') return await browserAny(channel, wire, binding, hostname)
  let records: readonly DnsRecord[]
  try {
    records = await asked(channel, rrtype, wire)
  } catch (error) {
    throw browserError(error, binding, hostname)
  }
  return shaped(rrtype, answerPacket(rrtype, wire, records), binding, hostname, ttl)
}

/**
 * `resolveAny`: each type it can hold, asked side by side. Only the records the asked name itself owns are joined, so an
 * alias answers its CNAME alone, as a server answers `ANY` for one. A type that failed is left out unless nothing
 * answered.
 */
async function browserAny (channel: Channel, wire: string, binding: string, hostname: string): Promise<unknown> {
  const outcomes = await Promise.allSettled(ANY_TYPES.map(async (type) => await asked(channel, type, wire)))
  const failures = outcomes.flatMap((outcome) => outcome.status === 'rejected' ? [outcome.reason as unknown] : [])
  const cancelled = failures.find((reason) => reason instanceof QueryFailure)
  if (cancelled !== undefined) throw browserError(cancelled, binding, hostname)
  const records = new Map<string, DnsRecord>()
  for (const outcome of outcomes) {
    if (outcome.status !== 'fulfilled') continue
    for (const record of outcome.value) {
      if ((record.name === '' ? '.' : record.name.toLowerCase()) === wire) records.set(`${String(record.type)} ${record.data.join(',')}`, record)
    }
  }
  if (records.size === 0 && failures.length > 0) throw browserError(failures[0], binding, hostname)
  return shaped('ANY', answerPacket('ANY', wire, [...records.values()]), binding, hostname, false)
}

/**
 * The addresses of one family, asked of the browser's DNS for their time to live. `undefined` where the lookup is the
 * one to answer: a name the browser serves itself, or one it does not ask the public DNS for, does not exist there, and
 * a question that cannot go the person's route is refused there.
 */
async function browserAddresses (channel: Channel, rrtype: string, binding: string, name: string, ttl: boolean): Promise<AddressRecords | undefined> {
  const wire = wireName(name)
  if (wire === undefined) return undefined
  try {
    return await browserAnswer(channel, rrtype, wire, binding, name, ttl) as AddressRecords
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 'ENOTFOUND' || code === 'EACCES') return undefined
    throw error
  }
}

/** `resolve<Type>` of `name`: an address record of a resolver with no server through the browser, else through the servers. */
async function resolveRecords (channel: Channel, rrtype: string, binding: string, name: string, ttl: boolean): Promise<unknown> {
  if ((rrtype === 'A' || rrtype === 'AAAA') && channel.servers.length === 0) {
    const viaDns = asksBrowser(channel) ? async (): Promise<AddressRecords | undefined> => await browserAddresses(channel, rrtype, binding, name, ttl) : undefined
    return await lookupAddresses(name, rrtype === 'A' ? 4 : 6, ttl, viaDns)
  }
  // Given an empty list: what Node answers for it.
  if (channel.servers.length === 0 && channel.named) throw queryError('UNKNOWN_ARES_ERROR', binding, name)
  const wire = wireName(name)
  if (wire === undefined) throw queryError('EBADNAME', binding, name)
  if (asksBrowser(channel)) return await browserAnswer(channel, rrtype, wire, binding, name, ttl)
  // Never given a list, and no browser to ask: what Node answers on a computer with no resolver.
  if (channel.servers.length === 0) throw queryError('ECONNREFUSED', binding, name)
  return await exchangeAndShape(channel, rrtype, wire, binding, name, ttl)
}

/** The error Node's `getHostByAddr` makes of text that is no address: libuv's `EINVAL`. */
function invalidAddress (ip: string): Error {
  return Object.assign(new Error(`getHostByAddr EINVAL ${ip}`), { errno: -22, code: 'EINVAL', syscall: 'getHostByAddr', hostname: ip })
}

/** The 32 nibbles of an IPv6 address, written in reverse under `ip6.arpa`; `undefined` for text that is no address. */
function arpaName (ip: string): string | undefined {
  const family = isIP(ip)
  if (family === 4) return `${ip.split('.').reverse().join('.')}.in-addr.arpa`
  if (family !== 6) return undefined
  const zone = ip.indexOf('%')
  const text = zone === -1 ? ip : ip.slice(0, zone)
  const halves = text.split('::')
  const groups = (part: string): string[] => {
    if (part === '') return []
    const pieces = part.split(':')
    const last = pieces[pieces.length - 1] as string
    if (!last.includes('.')) return pieces
    const octets = last.split('.').map(Number)
    return [...pieces.slice(0, -1), (((octets[0] as number) << 8) | (octets[1] as number)).toString(16), (((octets[2] as number) << 8) | (octets[3] as number)).toString(16)]
  }
  const head = groups(halves[0] as string)
  const tail = halves.length === 2 ? groups(halves[1] as string) : []
  const words = halves.length === 2 ? [...head, ...new Array<string>(8 - head.length - tail.length).fill('0'), ...tail] : head
  if (words.length !== 8) return undefined
  const nibbles = words.map((word) => word.padStart(4, '0')).join('').toLowerCase().split('')
  return `${nibbles.reverse().join('.')}.ip6.arpa`
}

/** `reverse(ip)`: the names the address's PTR record points to. */
async function reverseRecords (channel: Channel, ip: string, arpa: string): Promise<unknown[]> {
  if (asksBrowser(channel)) return await browserAnswer(channel, 'PTR', arpa, 'getHostByAddr', ip, false) as unknown[]
  if (channel.servers.length === 0) throw queryError('ENOTFOUND', 'getHostByAddr', ip)
  // A PTR answer is always an array of names.
  return await exchangeAndShape(channel, 'PTR', arpa, 'getHostByAddr', ip, false) as unknown[]
}

// ---------------------------------------------------------------------------------------------------------------------
// The resolver classes

/** What a record type is: the name of Node's call for it, and the type as it is asked for. */
interface Kind { readonly binding: string, readonly rrtype: string | undefined }

/** Node builds these in this order, so the prototype's methods are listed in it. */
const METHODS: ReadonlyArray<readonly [method: string, kind: Kind, rrtype: string | undefined]> = [
  ['resolveAny', { binding: 'queryAny', rrtype: 'ANY' }, 'ANY'],
  ['resolve4', { binding: 'queryA', rrtype: 'A' }, 'A'],
  ['resolve6', { binding: 'queryAaaa', rrtype: 'AAAA' }, 'AAAA'],
  ['resolveCaa', { binding: 'queryCaa', rrtype: 'CAA' }, 'CAA'],
  ['resolveCname', { binding: 'queryCname', rrtype: 'CNAME' }, 'CNAME'],
  ['resolveMx', { binding: 'queryMx', rrtype: 'MX' }, 'MX'],
  ['resolveNs', { binding: 'queryNs', rrtype: 'NS' }, 'NS'],
  ['resolveTlsa', { binding: 'queryTlsa', rrtype: 'TLSA' }, 'TLSA'],
  ['resolveTxt', { binding: 'queryTxt', rrtype: 'TXT' }, 'TXT'],
  ['resolveSrv', { binding: 'querySrv', rrtype: 'SRV' }, 'SRV'],
  ['resolvePtr', { binding: 'queryPtr', rrtype: 'PTR' }, 'PTR'],
  ['resolveNaptr', { binding: 'queryNaptr', rrtype: 'NAPTR' }, 'NAPTR'],
  ['resolveSoa', { binding: 'querySoa', rrtype: 'SOA' }, 'SOA'],
  ['reverse', { binding: 'getHostByAddr', rrtype: undefined }, undefined]
]

type Query = (this: ResolverBase, ...args: unknown[]) => unknown

type RecordMethod = 'resolve' | 'resolve4' | 'resolve6' | 'resolveAny' | 'resolveCaa' | 'resolveCname' | 'resolveMx' | 'resolveNaptr' | 'resolveNs' | 'resolvePtr' | 'resolveSoa' | 'resolveSrv' | 'resolveTlsa' | 'resolveTxt' | 'reverse'

/** A resolver: the calls every one has, and one method for each record type. */
export type ResolverInstance = ResolverBase & Record<RecordMethod, (...args: unknown[]) => unknown>

/** Node's validateString: the argument of the wrong type throws `ERR_INVALID_ARG_TYPE`. */
function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value)
}

/** `new Resolver([options])`: the channel, and the four calls every resolver has. */
export class ResolverBase {
  _handle: Channel

  constructor (options: unknown = undefined) {
    this._handle = new Channel(channelOptions(options))
  }

  /** Fails every query in flight with `ECANCELLED`. */
  cancel (): void {
    this._handle.cancel()
  }

  getServers (): string[] {
    return this._handle.servers.map(formatServer)
  }

  /** Replaces the list; a list with a string that is no server leaves the old one in place. */
  setServers (servers: unknown): void {
    this._handle.servers = parseServers(servers)
  }

  /** Validated and kept, as Node does; the browser binds the sockets, so no address reaches them. */
  setLocalAddress (ipv4: unknown, ipv6?: unknown): void {
    validateString(ipv4, 'ipv4')
    if (ipv6 !== undefined) validateString(ipv6, 'ipv6')
    const first = isIP(ipv4)
    if (first === 0) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Invalid IP address.')
    let v4: string | undefined = first === 4 ? ipv4 : undefined
    let v6: string | undefined = first === 6 ? ipv4 : undefined
    if (ipv6 !== undefined) {
      const second = isIP(ipv6 as string)
      if (second === 0) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Invalid IP address.')
      if (second === first) throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `Cannot specify two IPv${String(first)} addresses.`)
      if (second === 4) v4 = ipv6 as string
      else v6 = ipv6 as string
    }
    this._handle.localAddress = { ipv4: v4, ipv6: v6 }
  }
}

/** The calls of one resolver flavour: the record-type methods' makers, as Node's `resolver(bindingName)`. */
type MethodMaker = (kind: Kind) => Query

/** Node's createResolverClass: a `Resolver` class and the map `resolve(name, rrtype)` reads, built from the flavour's method maker. */
function createResolverClass (make: MethodMaker): { Resolver: new (options?: unknown) => ResolverInstance, resolveMap: Record<string, Query | undefined> } {
  const resolveMap: Record<string, Query | undefined> = Object.create(null) as Record<string, Query | undefined>
  // Named by its property, so a bundler renaming a class declared in a function cannot rename it: Node's is `Resolver`.
  const { Resolver } = { Resolver: class extends ResolverBase {} }
  for (const [method, kind, rrtype] of METHODS) {
    const query = make(kind)
    // A plain assignment makes the property Node's own kind (writable, configurable, enumerable), so a computed name needs no descriptor.
    ;(Resolver.prototype as unknown as Record<string, Query>)[method] = query
    if (rrtype !== undefined) resolveMap[rrtype] = query
  }
  return { Resolver: Resolver as unknown as new (options?: unknown) => ResolverInstance, resolveMap }
}

/** Node's callback `query`: `(name[, options], callback)`; a name or callback of the wrong type throws, a failure of the call itself arrives through the callback. */
function callbackMaker (kind: Kind): Query {
  const query: Query = function (this: ResolverBase, ...args: unknown[]): unknown {
    const [name] = args
    const options = args.length > 2 ? args[1] : undefined
    const callback = args.length > 2 ? args[2] : args[1]
    validateName(name)
    validateCallback(callback)
    const channel = this._handle
    let pending: Promise<unknown>
    if (kind.rrtype === undefined) {
      const arpa = arpaName(name)
      if (arpa === undefined) throw invalidAddress(name)
      pending = reverseRecords(channel, name, arpa)
    } else {
      pending = resolveRecords(channel, kind.rrtype, kind.binding, name, wantsTtl(options))
    }
    pending.then(
      (answer) => { fromEventLoop(() => { callback(null, answer) }) },
      (error: unknown) => { fromEventLoop(() => { (callback as (error: unknown) => void)(error) }) }
    )
    return {}
  }
  return asNodeFunction(query, kind.binding, 2)
}

/** Node's promise `query`: `(name[, options])`; a name of the wrong type throws, every other failure rejects. */
function promiseMaker (kind: Kind): Query {
  const query: Query = function (this: ResolverBase, ...args: unknown[]): unknown {
    const [name, options] = args
    validateName(name)
    const channel = this._handle
    if (kind.rrtype === undefined) {
      const arpa = arpaName(name)
      if (arpa === undefined) return Promise.reject(invalidAddress(name))
      return reverseRecords(channel, name, arpa)
    }
    return resolveRecords(channel, kind.rrtype, kind.binding, name, wantsTtl(options))
  }
  return asNodeFunction(query, kind.binding, 2)
}

const callbackClass = createResolverClass(callbackMaker)
const promiseClass = createResolverClass(promiseMaker)

/** `resolve(name[, rrtype], callback)` of the callback resolver: the record type picks one of the methods above. */
function callbackResolve (this: ResolverBase, hostname: unknown, rrtype: unknown, callback: unknown): unknown {
  let query: Query | undefined
  if (typeof rrtype === 'string') {
    query = callbackClass.resolveMap[rrtype]
  } else if (typeof rrtype === 'function') {
    query = callbackClass.resolveMap.A
    callback = rrtype
  } else {
    throw invalidArgType('rrtype', 'of type string', rrtype)
  }
  if (typeof query === 'function') return Reflect.apply(query, this, [hostname, callback])
  throw invalidArgValue('rrtype', 'is invalid', rrtype)
}

/** `resolve(name[, rrtype])` of the promise resolver. */
function promiseResolve (this: ResolverBase, hostname: unknown, rrtype: unknown): unknown {
  let query: Query | undefined
  if (rrtype !== undefined) {
    validateString(rrtype, 'rrtype')
    query = promiseClass.resolveMap[rrtype]
    if (typeof query !== 'function') throw invalidArgValue('rrtype', 'is invalid', rrtype)
  } else {
    query = promiseClass.resolveMap.A
  }
  return Reflect.apply(query as Query, this, [hostname])
}

const callbackPrototype = callbackClass.Resolver.prototype
const promisePrototype = promiseClass.Resolver.prototype
Object.defineProperty(callbackPrototype, 'resolve', { value: asNodeFunction(callbackResolve, 'resolve', 3), writable: true, configurable: true, enumerable: true })
Object.defineProperty(promisePrototype, 'resolve', { value: asNodeFunction(promiseResolve, 'resolve', 2), writable: true, configurable: true, enumerable: true })

/** `dns.Resolver`, whose methods take a callback. */
export const Resolver = callbackClass.Resolver

/** `dns.promises.Resolver`, whose methods return a promise. */
export const PromisesResolver = promiseClass.Resolver

// ---------------------------------------------------------------------------------------------------------------------
// The default resolvers

/**
 * The resolver the module's own functions are bound to. `dns.setServers` makes a new one for both forms, and
 * `dns.promises.setServers` for the promise form alone, as Node's two modules do; neither has a server to begin with.
 */
const defaults: { callback: ResolverBase | undefined, promises: ResolverBase | undefined } = { callback: undefined, promises: undefined }

function callbackDefault (): ResolverBase {
  return defaults.callback ??= new ResolverBase()
}

function promisesDefault (): ResolverBase {
  return defaults.promises ??= new ResolverBase()
}

/** `source` called on the default resolver, named `bound <name>` and measured as Node's bound function is. */
function bindDefault (source: (...args: never[]) => unknown, which: () => ResolverBase): (...args: unknown[]) => unknown {
  return asNodeFunction((...args: unknown[]) => Reflect.apply(source, which(), args) as unknown, `bound ${source.name}`, source.length)
}

/** The members of the module that are a resolver's own call made on the default resolver. */
type DefaultMember = RecordMethod | 'getServers'

const DEFAULT_MEMBERS: readonly DefaultMember[] = ['getServers', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTlsa', 'resolveTxt', 'reverse']

function boundMembers (prototype: object, which: () => ResolverBase): Record<DefaultMember, (...args: unknown[]) => unknown> {
  const methods = prototype as Record<DefaultMember, (...args: never[]) => unknown>
  const bound = {} as Record<DefaultMember, (...args: unknown[]) => unknown>
  for (const key of DEFAULT_MEMBERS) bound[key] = bindDefault(methods[key], which)
  return bound
}

type QueryMember = Exclude<DefaultMember, 'getServers'>

/** The module's own `getServers`, `resolve`, `resolve4`, ... on the default resolver of the callback form. */
export const callbackMembers = boundMembers(callbackClass.Resolver.prototype, callbackDefault) as Record<QueryMember, (...args: unknown[]) => unknown> & { getServers: () => string[] }

/** The same members on the default resolver of the promise form. */
export const promiseMembers = boundMembers(promiseClass.Resolver.prototype, promisesDefault) as Record<QueryMember, (...args: unknown[]) => Promise<unknown>> & { getServers: () => string[] }

/** `dns.setServers(servers)`: a new default resolver for both forms. */
export const setServers = asNodeFunction((servers: unknown): void => {
  const resolver = new Resolver()
  resolver.setServers(servers)
  defaults.callback = resolver
  defaults.promises = resolver
}, 'defaultResolverSetServers', 1)

/** `dns.promises.setServers(servers)`: a new default resolver for the promise form alone. */
export const promisesSetServers = asNodeFunction((servers: unknown): void => {
  const resolver = new PromisesResolver()
  resolver.setServers(servers)
  defaults.promises = resolver
}, 'defaultResolverSetServers', 1)

// ---------------------------------------------------------------------------------------------------------------------
// lookupService

function missingArguments (names: readonly string[]): Error {
  const quoted = names.map((name) => `"${name}"`)
  const list = quoted.length === 2 ? `${quoted[0] as string} and ${quoted[1] as string}` : `${quoted.slice(0, -1).join(', ')}, and ${quoted[quoted.length - 1] as string}`
  return codedError(TypeError, 'ERR_MISSING_ARGS', `The ${list} arguments must be specified`)
}

/** The resolver's `getnameinfo` error: `getnameinfo ENOTFOUND 192.0.2.1`, with libuv's errno for it. */
function nameInfoError (error: unknown, address: string): Error {
  const code = error instanceof Error && 'code' in error ? String((error as { code: unknown }).code) : 'ENOTFOUND'
  const [name, errno] = code === 'ETIMEOUT' ? ['EAI_AGAIN', -3001] as const : code === 'ENOTFOUND' || code === 'ENODATA' ? ['ENOTFOUND', -3008] as const : ['EAI_FAIL', -3004] as const
  return Object.assign(new Error(`getnameinfo ${name} ${address}`), { errno, code: name, syscall: 'getnameinfo', hostname: address })
}

/** The host name and service of an address and port: the first name its PTR record gives, and the service the fixed table names for the port. */
async function nameInfo (resolver: ResolverBase, address: string, port: number): Promise<{ hostname: string, service: string }> {
  const arpa = arpaName(address) as string
  let names: unknown[]
  try {
    names = await reverseRecords(resolver._handle, address, arpa)
  } catch (error) {
    // A call the site's permissions refuse is the site's own limit, not a name that is missing: it stays as it came.
    if (isDenial(error)) throw error
    throw nameInfoError(error, address)
  }
  if (names.length === 0) throw nameInfoError(undefined, address)
  return { hostname: names[0] as string, service: serviceName(port) }
}

function validatedService (address: unknown, port: unknown): { address: string, port: number } {
  if (typeof address !== 'string' || isIP(address) === 0) throw invalidArgValue('address', 'is invalid', address)
  return { address, port: validatePort(port) }
}

/** `dns.lookupService(address, port, callback)`: `(error, hostname, service)`. */
export const lookupService = asNodeFunction((...args: unknown[]): unknown => {
  if (args.length !== 3) throw missingArguments(['address', 'port', 'callback'])
  const [target, rawPort, callback] = args
  const { address, port } = validatedService(target, rawPort)
  validateCallback(callback)
  nameInfo(callbackDefault(), address, port).then(
    ({ hostname, service }) => { fromEventLoop(() => { callback(null, hostname, service) }) },
    (error: unknown) => { fromEventLoop(() => { (callback as (error: unknown) => void)(error) }) }
  )
  return {}
}, 'lookupService', 3)

/** `dns.promises.lookupService(address, port)`: `{ hostname, service }`. */
export const lookupServicePromise = asNodeFunction((...args: unknown[]): Promise<{ hostname: string, service: string }> => {
  if (args.length !== 2) throw missingArguments(['address', 'port'])
  const { address, port } = validatedService(args[0], args[1])
  return nameInfo(promisesDefault(), address, port)
}, 'lookupService', 2)

