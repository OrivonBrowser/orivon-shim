// One running digest, as Node's native `Hash` and `Hmac` handles keep it: fed with updates, asked for its bytes once and
// answering the same bytes after that, copied as it stands. Also the errors OpenSSL gives a digest it will not run.

import { HmacContext } from '../crypto-engine/keys-mac.js'
import type { Digest } from './crypto-kdf-digests.js'

const LIBRARY = 'digital envelope routines'

function opensslError (code: string, reason: string, message: string, stack?: string[]): Error {
  const error = new Error(message)
  if (stack !== undefined) Object.assign(error, { opensslErrorStack: stack })
  return Object.assign(error, { library: LIBRARY, reason, code })
}

/** What a name Node knows and its provider lacks (MD4, MDC2, Whirlpool) is refused with, and as much of OpenSSL's stack as Node gives. */
export function unsupportedDigest (trace: 'full' | 'short' | 'none' = 'full'): Error {
  const all = [`error:03000086:${LIBRARY}::initialization error`, `error:0308010C:${LIBRARY}::unsupported`]
  const stack = trace === 'none' ? undefined : all.slice(0, trace === 'short' ? 1 : 2)
  return opensslError('ERR_OSSL_EVP_UNSUPPORTED', 'unsupported', `error:0308010C:${LIBRARY}::unsupported`, stack)
}

/** What a length a fixed digest does not have is refused with by `createHash`. */
export function notExtendable (): Error {
  return opensslError('ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH', 'not XOF or invalid length', `error:030000B2:${LIBRARY}::not XOF or invalid length`)
}

interface Running {
  update: (data: Uint8Array) => unknown
  clone: () => Running
  digest: () => Uint8Array
  xof?: (length: number) => Uint8Array
}

export class RunningDigest {
  private result: Uint8Array | undefined
  private constructor (private readonly running: Running, private readonly length: number | undefined) {}

  /** The digest `found` with `length` bytes of output, which only an extendable-output digest may choose. */
  static hash (found: Digest, length: number | undefined): RunningDigest {
    if (found.xof !== undefined) return new RunningDigest(found.xof.create() as unknown as Running, length ?? found.size)
    if (found.hash === undefined) throw unsupportedDigest()
    if (length !== undefined && length !== found.size) throw notExtendable()
    return new RunningDigest(found.hash.create() as unknown as Running, undefined)
  }

  static hmac (found: Digest, key: Uint8Array): RunningDigest {
    if (found.xof !== undefined) throw new Error('error:00000000:lib(0)::reason(0)')
    if (found.hash === undefined) throw unsupportedDigest('short')
    return new RunningDigest(HmacContext.create(found.name, key) as unknown as Running, undefined)
  }

  update (data: Uint8Array): void {
    if (this.result === undefined) this.running.update(data)
  }

  digest (): Uint8Array {
    this.result ??= this.length === undefined ? this.running.digest() : (this.running.xof as (length: number) => Uint8Array).call(this.running, this.length)
    return this.result
  }

  /** A copy for `Hash#copy`: an extendable-output digest takes the length given, or its own default, never its source's. */
  copy (found: Digest, length: number | undefined): RunningDigest {
    if (found.xof === undefined && length !== undefined && length !== found.size) throw notExtendable()
    return new RunningDigest(this.running.clone(), found.xof === undefined ? undefined : length ?? found.size)
  }
}
