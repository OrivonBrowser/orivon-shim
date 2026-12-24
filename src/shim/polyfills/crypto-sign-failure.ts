// What a one-shot `sign`, `verify` or `diffieHellman` fails with once its arguments are accepted: an OpenSSL error as
// Node surfaces one. The call that fails synchronously throws an `Error` with the OpenSSL `code`, `library` and `reason`;
// the same failure handed to a callback carries the message (and the error stack where OpenSSL left one) only, which is
// how Node's thread-pool jobs report it. The primitives throw a `JobFailure`; `runJob` turns it into the error of
// the form the call is in.

import { queueFromEventLoop } from '../uncaught.js'

/** The OpenSSL errors the one-shot primitives raise: the hexadecimal error code, the library and the reason, as OpenSSL prints them. */
export const OPENSSL = {
  pssCannotEncrypt: ['1C8000B2', 'Provider routines', 'operation not supported for this keytype'],
  invalidDigest: ['1C80007A', 'Provider routines', 'invalid digest'],
  unsupportedKeyType: ['03000096', 'digital envelope routines', 'operation not supported for this keytype'],
  digestNotAllowed: ['1C8000AE', 'Provider routines', 'digest not allowed'],
  saltTooSmall: ['1C8000AC', 'Provider routines', 'pss saltlen too small'],
  illegalPadding: ['1C8000A5', 'Provider routines', 'illegal or unsupported padding mode'],
  invalidPadding: ['1C8000A8', 'Provider routines', 'invalid padding mode'],
  invalidSaltLength: ['1C800070', 'Provider routines', 'invalid salt length'],
  mismatchingDomain: ['1C8000CB', 'Provider routines', 'mismatching domain parameters'],
  failedDerivation: ['1C8000A4', 'Provider routines', 'failed during derivation'],
  dataTooLarge: ['0200006E', 'rsa routines', 'data too large for key size'],
  digestTooBig: ['02000070', 'rsa routines', 'digest too big for rsa key'],
  badEValue: ['02000065', 'rsa routines', 'bad e value'],
  modulusTooLarge: ['02000069', 'rsa routines', 'modulus too large']
} as const

export type Description = readonly [hex: string, library: string, reason: string]

/** The error code Node gives an OpenSSL error: `ERR_OSSL_` and the reason, after the library's prefix where Node has one. */
const CODE_PREFIX: Record<string, string> = { 'rsa routines': 'RSA_', 'digital envelope routines': 'EVP_', 'Diffie-Hellman routines': 'DH_' }

const RSA_LIBRARY_STACK = ['error:1C880004:Provider routines::RSA lib']

export class JobFailure extends Error {
  readonly code: string
  readonly library: string | undefined
  readonly reason: string | undefined
  readonly opensslErrorStack: string[]

  /** What a callback is told where the call itself would have thrown this message: Node's job reports a failure it has no OpenSSL error for as the operation's name. */
  private readonly callbackMessage: string | undefined

  constructor (message: string, code: string, library?: string, reason?: string, stack: string[] = [], callbackMessage?: string) {
    super(message)
    this.callbackMessage = callbackMessage
    this.code = code
    this.library = library
    this.reason = reason
    this.opensslErrorStack = stack
  }

  /** The error of a call that returns its result: it has the code, the library and the reason. */
  toSync (): Error {
    const error = new Error(this.message)
    if (this.opensslErrorStack.length > 0) Object.assign(error, { opensslErrorStack: this.opensslErrorStack })
    if (this.library !== undefined) Object.assign(error, { library: this.library, reason: this.reason })
    return Object.assign(error, { code: this.code })
  }

  /** The error of a call that has a callback: the message, and the stack where there is one. */
  toAsync (): Error {
    const error = new Error(this.callbackMessage ?? this.message)
    if (this.opensslErrorStack.length > 0) Object.assign(error, { opensslErrorStack: this.opensslErrorStack })
    return error
  }
}

/** The failure `what` names. An `rsa routines` error carries the provider's `RSA lib` line under it, as OpenSSL leaves it, unless the caller says what stack its own call leaves. */
export function openssl (what: Description, stack: string[] = what[1] === 'rsa routines' ? RSA_LIBRARY_STACK : []): JobFailure {
  const [hex, library, reason] = what
  const code = `ERR_OSSL_${CODE_PREFIX[library] ?? ''}${reason.toUpperCase().replace(/ /g, '_')}`
  return new JobFailure(`error:${hex}:${library}::${reason}`, code, library, reason, stack)
}

/** Node's own refusal of an operation, with no OpenSSL error behind it. */
export const operationFailed = (message: string): JobFailure => new JobFailure(message, 'ERR_CRYPTO_OPERATION_FAILED', undefined, undefined, [], 'Deriving bits failed')

/**
 * Runs `job` as Node runs a one-shot call: at once when there is no `callback`, its failure thrown with the code; when
 * there is one, after the call has returned, the failure handed over without it, or the result as `(null, result)`.
 * A callback that throws is an uncaught exception, as it is in Node.
 */
export function runJob<Raw, Result> (job: () => Raw, shape: (raw: Raw) => Result, callback: unknown): Result | undefined {
  if (callback === undefined) {
    try {
      return shape(job())
    } catch (error) {
      throw error instanceof JobFailure ? error.toSync() : error
    }
  }
  queueFromEventLoop(() => {
    let error: unknown = null
    let result: Result | undefined
    try {
      result = shape(job())
    } catch (failure) {
      error = failure instanceof JobFailure ? failure.toAsync() : failure
    }
    Reflect.apply(callback as (...args: unknown[]) => void, undefined, error === null ? [null, result] : [error])
  })
  return undefined
}
