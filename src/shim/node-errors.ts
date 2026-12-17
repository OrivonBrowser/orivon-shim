// Every Node-shaped error this package builds: toNodeError maps an
// OrivonError (src/contracts/errors.ts) onto what Node code branches on
// (`err.code`, `err.errno`, `err.syscall`), and the builders below make the
// ERR_* / system errors Node itself would have thrown. Shared by net, http,
// tls, dgram, dns and fs.
//
// What an app reads of such an error is Node's: `name` is `Error`, and for a failed call of a socket, a server or the
// resolver the `message` is the text Node puts there (`connect ECONNREFUSED 127.0.0.1:8080`, `read ECONNRESET`,
// `getaddrinfo ENOTFOUND example.test`, `listen EADDRINUSE: address already in use 127.0.0.1:8080`), so `String(error)`
// and the first line of the stack read as Node's. What the browser answered stays on `orivonCode`. The browser's own
// name for its errors, `OrivonError`, stays with the calls an app makes on `orivon.*` itself.
//
// FOUR DELIBERATE CHOICES in toNodeError:
//
// 1. 'denied' never becomes a fake errno -- Node code commonly retries on
//    ECONNREFUSED/ETIMEDOUT, and a permission refusal disguised as one
//    gets "fixed" by retrying forever. `.code` stays 'denied'; `.orivonCode`
//    carries the same value for anyone branching on it deliberately. A
//    listen, a bind or a connect the browser refused never reaches this
//    mapping: it is Node's `EACCES`, the code for a call the caller has no
//    right to make, with what the app asked for (net/refused.ts).
// 2. A real `platformCode` wins. Only when it is absent is a Node errno
//    synthesised from the Orivon code (see synthesiseCode).
// 3. `isOrivonError` is STRUCTURAL, never `instanceof Error` -- A152: a
//    real denial crossing back from the main world
//    (../preload/surface/main-world-socket.ts) can carry every field correctly
//    while never being `instanceof Error` here. Still fails closed:
//    `code` must be one of the closed enum's own values, or toNodeError's
//    'internal' fallback fires instead.
// 4. The name is never copied from the browser's error. An app may print, compare or switch on `error.name` and
//    `String(error)`, and Node has no `OrivonError`: an error that stands for a Node error has Node's name.

import type { OrivonError, OrivonErrorCode } from '../contracts/errors.js'

export interface NodeShapedError extends Error {
  code: string
  /** The original closed-enum value, always present, regardless of what `code` reads. */
  orivonCode: OrivonErrorCode
  errno?: number
  syscall?: string
  address?: string
  port?: number
  hostname?: string
}

/** What the caller knows about the operation that failed; every field is copied onto the error when present. */
export interface ErrorContext {
  readonly syscall?: string
  readonly address?: string
  readonly port?: number
  readonly hostname?: string
}

/**
 * Every value OrivonErrorCode actually has -- see contracts/errors.ts.
 * Duplicated from src/broker/errors.ts's own identical set rather than
 * imported: that file is on the other side of the broker/shim trust
 * boundary (src/shim/README.md forbids importing src/broker/), and
 * contracts/errors.ts itself emits no runtime code to import instead. Built
 * from a `Record`, matching the broker-side copy, so a code
 * contracts/errors.ts adds and this file forgets is a type error.
 */
const ORIVON_ERROR_CODE_RECORD: Readonly<Record<OrivonErrorCode, true>> = {
  denied: true, revoked: true, unreachable: true, timeout: true, reset: true, closed: true,
  limit: true, invalid: true, notFound: true, exists: true, internal: true, unavailable: true
}
const ORIVON_ERROR_CODES: ReadonlySet<OrivonErrorCode> = new Set(Object.keys(ORIVON_ERROR_CODE_RECORD) as OrivonErrorCode[])

/** Node's negative errno for each code, in Linux numbering (libuv's EAI_* for resolver codes). */
const ERRNO: Readonly<Record<string, number>> = {
  EPERM: -1, ENOENT: -2, EBADF: -9, EACCES: -13, EEXIST: -17, ENOTDIR: -20, EISDIR: -21, EINVAL: -22,
  EMFILE: -24, ENOSPC: -28, EROFS: -30, EPIPE: -32, ENOTEMPTY: -39, EPROTO: -71, EMSGSIZE: -90,
  EADDRINUSE: -98, EADDRNOTAVAIL: -99, ENETDOWN: -100, ENETUNREACH: -101, ECONNABORTED: -103,
  ECONNRESET: -104, EISCONN: -106, ENOTCONN: -107, ETIMEDOUT: -110, ECONNREFUSED: -111, EHOSTUNREACH: -113,
  EAI_AGAIN: -3001, EAI_FAIL: -3004, ENOTFOUND: -3008
}

export function isOrivonError (value: unknown): value is OrivonError {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { name?: unknown, message?: unknown, code?: unknown }
  return typeof candidate.name === 'string' &&
    typeof candidate.message === 'string' &&
    typeof candidate.code === 'string' &&
    ORIVON_ERROR_CODES.has(candidate.code as OrivonErrorCode)
}

function isAlreadyMapped (value: unknown): value is NodeShapedError {
  return value instanceof Error &&
    typeof (value as { code?: unknown }).code === 'string' &&
    typeof (value as { orivonCode?: unknown }).orivonCode === 'string'
}

/** The Node errno a failure with no platformCode most plausibly was; the Orivon code itself when nothing fits. */
function synthesiseCode (orivonCode: OrivonErrorCode, syscall: string | undefined): string {
  switch (orivonCode) {
    case 'timeout': return 'ETIMEDOUT'
    case 'reset': return 'ECONNRESET'
    case 'unreachable': return syscall === 'getaddrinfo' ? 'ENOTFOUND' : 'ECONNREFUSED'
    case 'closed': return syscall === 'write' ? 'EPIPE' : 'closed'
    default: return orivonCode
  }
}

/** The calls Node words as `<syscall> <code> <where>`: a socket's, a server's, a datagram socket's and the resolver's. A file's failure is worded by `fs/errors.ts`. */
const WORDED_SYSCALLS: ReadonlySet<string> = new Set(['connect', 'listen', 'bind', 'send', 'read', 'write', 'shutdown', 'accept', 'getaddrinfo'])

/** libuv's sentence for the codes a `listen` fails with; Node puts it after the code. */
const LISTEN_SENTENCE: Readonly<Record<string, string>> = {
  EADDRINUSE: 'address already in use', EACCES: 'permission denied', EADDRNOTAVAIL: 'address not available'
}

/** Node's text for a system error: `connect ECONNREFUSED 127.0.0.1:8080`, `read ECONNRESET`, `listen EADDRINUSE: address already in use 127.0.0.1:8080`. */
function systemText (code: string, syscall: string, context: ErrorContext): string {
  const target = context.hostname ?? (context.address !== undefined
    ? `${context.address}${context.port !== undefined ? `:${String(context.port)}` : ''}`
    : undefined)
  const sentence = syscall === 'listen' ? LISTEN_SENTENCE[code] : undefined
  const head = sentence === undefined ? `${syscall} ${code}` : `${syscall} ${code}: ${sentence}`
  return target === undefined ? head : `${head} ${target}`
}

/** Adds errno and the context fields, never replacing a value the error already has. */
function decorate<E extends Error & { code?: string, errno?: number }> (error: E, context: ErrorContext): E {
  const target = error as Error & Record<string, unknown>
  const errno = error.code !== undefined ? ERRNO[error.code] : undefined
  if (errno !== undefined && target.errno === undefined) target.errno = errno
  for (const key of ['syscall', 'address', 'port', 'hostname'] as const) {
    if (context[key] !== undefined && target[key] === undefined) target[key] = context[key]
  }
  return error
}

/** Node-http client code only ever sees errors through this: never a raw OrivonError. */
export function toNodeError (value: unknown, context: ErrorContext = {}): NodeShapedError {
  if (isAlreadyMapped(value)) return decorate(value, context)
  if (!isOrivonError(value)) {
    const wrapped = (value instanceof Error ? value : new Error(String(value))) as NodeShapedError
    if (typeof (wrapped as { code?: unknown }).code !== 'string') wrapped.code = 'internal'
    wrapped.orivonCode = 'internal'
    return decorate(wrapped, context)
  }

  const orivonCode = value.code
  const code = orivonCode === 'denied' ? 'denied' : (value.platformCode ?? synthesiseCode(orivonCode, context.syscall))
  const message = orivonCode === 'denied'
    ? `orivon: connection denied by capability grant (${value.message})`
    : value.message

  // The message is made before the error, so the stack's first line holds the text the app reads.
  const worded = context.syscall !== undefined && WORDED_SYSCALLS.has(context.syscall) && ERRNO[code] !== undefined
  const error = new Error(worded ? systemText(code, context.syscall as string, context) : message) as NodeShapedError
  error.code = code
  error.orivonCode = orivonCode
  return decorate(error, context)
}

/** An ERR_* error the way Node's internal/errors builds one: the right constructor, plus `code`. */
export function codedError<C extends new (message: string) => Error> (Ctor: C, code: string, message: string): InstanceType<C> & { code: string } {
  return Object.assign(new Ctor(message) as InstanceType<C>, { code })
}

/** A system error Node would have produced itself, message and all: `send EMSGSIZE 1.2.3.4:6881`. */
export function systemError (code: string, syscall: string, context: ErrorContext = {}): Error & { code: string, errno?: number } {
  const error = Object.assign(new Error(systemText(code, syscall, context)), { code })
  return decorate(error, { ...context, syscall })
}

/** Node's ConnResetException: 'socket hang up' before a response, 'aborted' during one. */
export function connResetError (message: 'socket hang up' | 'aborted'): Error & { code: string } {
  return codedError(Error, 'ECONNRESET', message)
}

/** Node's AbortError, as `signal`-driven cancellation raises it. */
export function abortError (reason?: unknown): Error & { code: string } {
  const error = codedError(Error, 'ABORT_ERR', 'The operation was aborted')
  error.name = 'AbortError'
  if (reason !== undefined) (error as Error & { cause?: unknown }).cause = reason
  return error
}
