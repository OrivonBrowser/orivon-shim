// A connect that names its own `lookup`, or asks for an address `family`: it resolves the host here, in Node's order
// and with Node's errors and events, and dials the addresses it got one at a time.
//
// A connect that names neither hands the host to the browser (`orivon.net.connect`), which resolves it and checks
// every answer against the app's grants. That stays the way for such a call: the browser's grant on a host name
// authorises the name, never an address it resolved to, so a connect by address is judged by the grants that cover
// that address (a grant of every public address, or of the address itself). A `lookup` the app wrote is the app's
// own choice of address, so it dials what it answers. A `family` with no `lookup` asks the shim's own `dns.lookup`
// for an address of that family; where the grants name the host and not its addresses the browser refuses the
// address, and the connect goes on by the name, as one with no `family` does, so a call that worked before
// `family` was honoured keeps working. `localAddress` and `localPort` are checked and not sent: the browser's
// dial (`ConnectOptions`) binds no local end.
//
// What Node does, and this file copies, in its own order (`lookupAndConnect` and `lookupAndConnectMultiple` in
// lib/net.js of Node 24):
//   - the options are checked before any lookup: `localAddress` an IP address, `localPort` a number,
//     `autoSelectFamily` a boolean, `autoSelectFamilyAttemptTimeout` an integer of at least 1, `lookup` a function;
//   - a host that is an IP address is dialled as it is, and no lookup runs;
//   - the lookup is called as `lookup(host, { family, hints, all? }, callback)`, with `all: true` when the connect
//     may try several addresses (`autoSelectFamily`, no `family` of 4 or 6, no `localAddress`), and the `'lookup'`
//     event is emitted for each address it answers;
//   - several valid addresses are tried in turn, the family of the first one first and the families alternating,
//     each given `autoSelectFamilyAttemptTimeout` ms before the next is tried (the last is given as long as the
//     browser allows), and the failures of all of them are one `AggregateError`; a single address is a plain dial;
//   - an address the connect's `blockList` holds is never dialled: a lone address ends the connect with
//     `ERR_IP_BLOCKED` right after its `connectionAttempt`, one of several is a failed attempt of its own
//     (`connectionAttemptFailed`, never a `connectionAttempt` and never in `autoSelectFamilyAttemptedAddresses`).
//
// A `blockList` also takes a name the browser would resolve by itself into this file: the shim asks its own
// `dns.lookup` for every address of the name first. When none is on the list the name is dialled as it is, and the
// browser picks among addresses the list does not hold; when one is, the answered addresses are dialled one at a time
// as above. The browser can pick an address of its own that no lookup of the shim showed, so once a list is in force
// a dial by name is made only after such a clean answer, never as the way out of a refused address or lookup.

import type { TcpSocket } from '../../contracts/handles.js'
import { invalidOption } from '../arg-errors.js'
import { codedError, systemError } from '../node-errors.js'
import { lookup as shimLookup } from './dns.js'
import { isIP } from './isip.js'
import { ipBlocked, isBlocked, type AddressScreen } from './block-list-option.js'
import { attemptTimeoutOption, getDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout } from './auto-select-family.js'
import type { ConnectTarget } from './args.js'

/** `dns.ADDRCONFIG` on the platform the shim answers for (`linux`, see `../node-identity.ts`): what Node asks a lookup for unless `family` is 4 or 6. */
const ADDRCONFIG = 32

export type LookupFunction = (hostname: string, options: Record<string, unknown>, callback: (...answer: unknown[]) => void) => unknown

/** How a connect resolves its host: the lookup, what it is called with, and how long an address gets. */
export interface LookupPlan {
  readonly lookup: LookupFunction
  /** The app's own `lookup`: its answer is dialled as it stands, and a refusal of an address is final. */
  readonly custom: boolean
  readonly options: Record<string, unknown>
  /** The lookup is asked for every address and answers a list. */
  readonly all: boolean
  readonly attemptTimeoutMs: number
  /** The list the connect screens addresses with: an address it holds is never dialled. */
  readonly blockList?: AddressScreen
  /** The browser resolves the name itself: the lookup is asked for every address, to find whether the list holds one. */
  readonly screenOnly: boolean
}

/** What a connect needs of its socket: the events Node emits, one dial of an address, and the error a failed dial reads as. */
export interface ConnectContext {
  readonly host: string
  readonly port: number
  /** `options.port` as the app passed it, for the text of an address family error. */
  readonly askedPort: unknown
  /** Aborted when the socket is destroyed. */
  readonly signal: AbortSignal
  emit (event: string, ...args: unknown[]): void
  /** One dial of `address`, waiting its turn in the realm's dial queue; rejects with the browser's own error. */
  dialAddress (address: string, signal: AbortSignal): Promise<TcpSocket>
  /** The dial of the host by its name, as a connect with no `lookup` and no `family` makes. */
  dialName (): Promise<TcpSocket>
  /** The error a failed dial of `address` is to the app (`Socket#connectFailure`). */
  failure (error: unknown, address: string): Error
  /** Called with the `address:port` list of a connect that tries several addresses. */
  attempted (list: string[]): void
}

/** A connect that failed here, with the error the socket is destroyed with: already Node-shaped, never mapped again. */
export class ConnectFailure extends Error {
  constructor (readonly error: Error) {
    super(error.message)
  }
}

/** The socket was destroyed while its connect was under way: nothing is left to report. */
export class ConnectAbandoned extends Error {}

function invalidIpAddress (value: unknown): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_IP_ADDRESS', `Invalid IP address: ${String(value)}`)
}

/** `ERR_INVALID_ADDRESS_FAMILY`, which carries the host and port asked for. */
function invalidAddressFamily (family: unknown, host: string, port: unknown): RangeError & { code: string, host: string, port: unknown } {
  return Object.assign(codedError(RangeError, 'ERR_INVALID_ADDRESS_FAMILY', `Invalid address family: ${String(family)} ${host}:${String(port)}`), { host, port })
}

function showValue (value: unknown): string {
  if (typeof value === 'string') return `'${value}'`
  if (typeof value === 'object' && value !== null) return Array.isArray(value) ? '[]' : '{}'
  return String(value)
}

/** The family a connect passes on: Node's `socketToDnsFamily`, the two names of 4 and 6 turned into numbers. */
function dnsFamily (family: unknown): unknown {
  if (family === 'IPv4') return 4
  if (family === 'IPv6') return 6
  return family
}

/**
 * Checks the options of a connect to `host` as Node does before it does anything, and says how to resolve it:
 * `undefined` for a host the browser resolves (an IP address, or no `lookup` and no `family` of 4 or 6, and no
 * `blockList` to screen its addresses with).
 */
export function planConnect (options: ConnectTarget, host: string, blockList?: AddressScreen): LookupPlan | undefined {
  const { localAddress, localPort } = options
  if (Boolean(localAddress) && isIP(localAddress as string) === 0) throw invalidIpAddress(localAddress)
  if (Boolean(localPort) && typeof localPort !== 'number') throw invalidOption('localPort', 'of type number', localPort)
  let autoSelectFamily = getDefaultAutoSelectFamily()
  if (options.autoSelectFamily !== undefined && options.autoSelectFamily !== null) {
    if (typeof options.autoSelectFamily !== 'boolean') throw invalidOption('autoSelectFamily', 'of type boolean', options.autoSelectFamily)
    autoSelectFamily = options.autoSelectFamily
  }
  let attemptTimeoutMs = getDefaultAutoSelectFamilyAttemptTimeout()
  if (options.autoSelectFamilyAttemptTimeout !== undefined && options.autoSelectFamilyAttemptTimeout !== null) {
    attemptTimeoutMs = attemptTimeoutOption(options.autoSelectFamilyAttemptTimeout)
  }
  if (isIP(host) !== 0) return undefined

  // The shim's own `dns.lookup` is the lookup of a connect that names none: an app that passes it asks for the default.
  const custom = options.lookup !== undefined && options.lookup !== null && options.lookup !== shimLookup
  if (custom && typeof options.lookup !== 'function') throw invalidOption('lookup', 'of type function', options.lookup)
  const family = dnsFamily(options.family)
  if (!custom) {
    if (family !== undefined && family !== null && family !== 0 && family !== 4 && family !== 6) {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.family' must be one of: 0, 4, 6. Received ${showValue(family)}`)
    }
    // No `lookup` and no family to honour: the browser resolves the name and tries its addresses.
    if (family !== 4 && family !== 6 && blockList === undefined) return undefined
  }
  const pinned = family === 4 || family === 6
  const hints: unknown = options.hints || 0
  const all = !pinned && !localAddress && autoSelectFamily
  // A name the browser would resolve is looked up for every address, so that the list can screen all of them.
  const screenOnly = !custom && !pinned
  const lookupOptions: Record<string, unknown> = { family, hints: !pinned && hints === 0 ? ADDRCONFIG : hints }
  if (all || screenOnly) lookupOptions.all = true
  return {
    lookup: custom ? options.lookup as LookupFunction : shimLookup as unknown as LookupFunction,
    custom,
    options: lookupOptions,
    all,
    attemptTimeoutMs,
    ...(blockList === undefined ? {} : { blockList }),
    screenOnly
  }
}

/** What `lookup` called back with, once; the lookup throwing instead rejects. */
async function askLookup (plan: LookupPlan, host: string): Promise<unknown[]> {
  return await new Promise<unknown[]>((resolve, reject) => {
    let answered = false
    try {
      plan.lookup(host, { ...plan.options }, (...answer) => {
        if (answered) return
        answered = true
        resolve(answer)
      })
    } catch (error) {
      answered = true
      reject(error)
    }
  })
}

/** The error of a failed dial the app's own `lookup` chose, or a refusal the shim's lookup may answer again by name. */
function isRefusal (error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { orivonCode?: unknown }).orivonCode === 'denied'
}

/** One address, dialled alone: its attempt is announced, and its failure is the connect's. An address the list holds is not dialled and fails after its announcement, with no `connectionAttemptFailed`. */
async function dialOne (context: ConnectContext, plan: LookupPlan, address: string, family: number): Promise<TcpSocket> {
  context.emit('connectionAttempt', address, context.port, family)
  if (isBlocked(plan.blockList, address, family)) throw new ConnectFailure(ipBlocked(address))
  try {
    return await context.dialAddress(address, context.signal)
  } catch (error) {
    const failure = context.failure(error, address)
    context.emit('connectionAttemptFailed', address, context.port, family, failure)
    throw new ConnectFailure(failure)
  }
}

interface Candidate { readonly address: string, readonly family: 4 | 6 }

/** Node's pick of the addresses to try: the valid ones, each once, the family of the first first and the families alternating. */
function candidatesOf (context: ConnectContext, error: unknown, addresses: ArrayLike<unknown>): Candidate[] {
  const valid: Array<Candidate[]> = [[], []]
  const seen: Array<Set<string>> = [new Set(), new Set()]
  let preferred: Record<number, number> | undefined
  for (let index = 0; index < addresses.length; index += 1) {
    const { address, family } = addresses[index] as { address?: unknown, family?: unknown }
    context.emit('lookup', error, address, family, context.host)
    if (context.signal.aborted) throw new ConnectAbandoned()
    if (typeof address === 'string' && isIP(address) !== 0 && (family === 4 || family === 6)) {
      preferred ??= family === 6 ? { 6: 0, 4: 1 } : { 4: 0, 6: 1 }
      const side = preferred[family] as number
      if (!seen[side]?.has(address)) {
        seen[side]?.add(address)
        valid[side]?.push({ address, family })
      }
    }
  }
  const first = valid[0] ?? []
  const second = valid[1] ?? []
  if (first.length === 0 && second.length === 0) {
    const { address, family } = addresses[0] as { address?: unknown, family?: unknown }
    if (typeof address !== 'string' || isIP(address) === 0) throw invalidIpAddress(address)
    throw invalidAddressFamily(family, context.host, context.askedPort)
  }
  const order: Candidate[] = []
  for (let index = 0; index < Math.max(first.length, second.length); index += 1) {
    const one = first[index]
    const other = second[index]
    if (one !== undefined) order.push(one)
    if (other !== undefined) order.push(other)
  }
  return order
}

/** Several addresses in turn: each is given the attempt timeout, then abandoned for the next; every failure is kept. */
async function dialEach (context: ConnectContext, plan: LookupPlan, order: readonly Candidate[]): Promise<TcpSocket> {
  const errors: Error[] = []
  const attempted: string[] = []
  context.attempted(attempted)
  for (const [position, { address, family }] of order.entries()) {
    if (context.signal.aborted) throw new ConnectAbandoned()
    // An address the list holds is a failed attempt that was never made: no announcement, no dial, no timeout to wait.
    if (isBlocked(plan.blockList, address, family)) {
      const failure = ipBlocked(address)
      errors.push(failure)
      context.emit('connectionAttemptFailed', address, context.port, family, failure)
      continue
    }
    attempted.push(`${address}:${String(context.port)}`)
    context.emit('connectionAttempt', address, context.port, family)
    const attempt = new AbortController()
    const abandon = (): void => { attempt.abort() }
    context.signal.addEventListener('abort', abandon, { once: true })
    const dial = context.dialAddress(address, attempt.signal).then((handle) => ({ handle }), (error: unknown) => ({ error }))
    let timer: ReturnType<typeof setTimeout> | undefined
    // The last address has no one to give way to.
    const timeout = position === order.length - 1
      ? undefined
      : new Promise<'timeout'>((resolve) => { timer = setTimeout(() => { resolve('timeout') }, plan.attemptTimeoutMs) })
    const outcome = await (timeout === undefined ? dial : Promise.race([dial, timeout]))
    clearTimeout(timer)
    context.signal.removeEventListener('abort', abandon)
    if (outcome === 'timeout') {
      context.emit('connectionAttemptTimeout', address, context.port, family)
      errors.push(systemError('ETIMEDOUT', 'connect', { address, port: context.port }))
      attempt.abort()
      void dial.then((late) => { if ('handle' in late) late.handle.close().catch(() => {}) })
      continue
    }
    if ('handle' in outcome) return outcome.handle
    const failure = context.failure(outcome.error, address)
    errors.push(failure)
    context.emit('connectionAttemptFailed', address, context.port, family, failure)
  }
  const first = errors[0] as (Error & { code?: unknown }) | undefined
  throw new ConnectFailure(Object.assign(new AggregateError(errors), { code: first?.code }))
}

/** What the lookup answered, dialled: one address as itself, several as `dialEach` tries them. */
async function dialAnswer (context: ConnectContext, plan: LookupPlan, answer: unknown[]): Promise<TcpSocket> {
  if (!plan.all) {
    const [error, address, family] = answer
    context.emit('lookup', error, address, family, context.host)
    if (context.signal.aborted) throw new ConnectAbandoned()
    if (Boolean(error)) throw new ConnectFailure(error as Error)
    if (typeof address !== 'string' || isIP(address) === 0) throw new ConnectFailure(invalidIpAddress(address))
    if (family !== 4 && family !== 6) throw new ConnectFailure(invalidAddressFamily(family, context.host, context.askedPort))
    return await dialOne(context, plan, address, family)
  }
  const [error, addresses] = answer
  if (Boolean(error)) {
    context.emit('lookup', error, undefined, undefined, context.host)
    throw new ConnectFailure(error as Error)
  }
  let order: Candidate[]
  try {
    order = candidatesOf(context, error, addresses as ArrayLike<unknown>)
  } catch (failure) {
    throw failure instanceof ConnectAbandoned ? failure : new ConnectFailure(failure as Error)
  }
  const only = order[0]
  if (order.length === 1 && only !== undefined) return await dialOne(context, plan, only.address, only.family)
  return await dialEach(context, plan, order)
}

/** What `dialScreened` answers when the browser is to resolve and dial the name itself. */
const BY_NAME: unique symbol = Symbol('orivon-node-shim.dial-by-name')

/**
 * A name the browser resolves, under a list: the name is dialled as it is, `BY_NAME`, when the list holds none of its
 * addresses. Otherwise the answer is dialled address by address, as Node does, and the first address alone when the
 * connect asks for one (`autoSelectFamily` off, or a `localAddress`); a failed lookup is the connect's error.
 */
async function dialScreened (context: ConnectContext, plan: LookupPlan, answer: unknown[]): Promise<TcpSocket | typeof BY_NAME> {
  const [error, addresses] = answer
  const list = Array.isArray(addresses) ? addresses as Array<{ address?: unknown, family?: unknown }> : []
  const holds = list.some(({ address, family }) => typeof address === 'string' && isBlocked(plan.blockList, address, Number(family)))
  if (!Boolean(error) && !holds) {
    if (context.signal.aborted) throw new ConnectAbandoned()
    return BY_NAME
  }
  if (plan.all) return await dialAnswer(context, plan, answer)
  const first = list[0]
  return await dialAnswer(context, plan, Boolean(error) || first === undefined ? [error] : [null, first.address, first.family])
}

/**
 * Resolves the host as the plan says and dials what comes back. Rejects with a `ConnectFailure` for what the socket
 * is to be destroyed with, and with the browser's own error for a dial by name.
 */
export async function dialResolved (context: ConnectContext, plan: LookupPlan): Promise<TcpSocket> {
  try {
    const answer = await askLookup(plan, context.host)
    const dialled = await (plan.screenOnly ? dialScreened(context, plan, answer) : dialAnswer(context, plan, answer))
    if (dialled !== BY_NAME) return dialled
  } catch (error) {
    // An address the browser refused, or a name it would not resolve for the lookup, can still be dialled by its
    // name when the shim's lookup chose the address: the name is what the grants cover then. Not under a list:
    // the browser would pick an address of its own, one the list may hold.
    const reason = error instanceof ConnectFailure ? error.error : error
    const refused = isRefusal(reason) || (reason instanceof AggregateError && reason.errors.every(isRefusal))
    if (!plan.custom && plan.blockList === undefined && refused && !context.signal.aborted) return await context.dialName()
    if (error instanceof ConnectFailure || error instanceof ConnectAbandoned) throw error
    throw new ConnectFailure(error as Error)
  }
  return await context.dialName()
}
