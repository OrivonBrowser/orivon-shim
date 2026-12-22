// The errors `createCipheriv`'s streams throw, in Node 24.11.1's words: OpenSSL's own, decorated as Node decorates them
// (`library`, `reason`, `ERR_OSSL_*`), and Node's `ERR_CRYPTO_*`.

import { codedError } from '../node-errors.js'
import type { OpensslError } from '../crypto-engine/engine.js'

/** The library names Node puts into the code; a provider's errors carry none. */
const PREFIXES: Record<string, string> = { 'digital envelope routines': 'EVP_' }

function opensslMessage ({ code, library, reason }: OpensslError): string {
  return `error:${code.toString(16).toUpperCase().padStart(8, '0')}:${library}::${reason}`
}

/** What Node's `ThrowCryptoError` throws: the oldest error OpenSSL queued, or `fallback` when it queued none. */
export function cryptoError (errors: readonly OpensslError[], fallback: string): Error {
  const [first, ...rest] = errors
  if (first === undefined) return new Error(fallback)
  const { library, reason } = first
  return Object.assign(new Error(opensslMessage(first)), {
    ...(rest.length > 0 ? { opensslErrorStack: rest.map(opensslMessage) } : {}),
    library,
    reason,
    code: `ERR_OSSL_${PREFIXES[library] ?? ''}${reason.toUpperCase().replace(/ /g, '_')}`
  })
}

export const unsupportedCipher = (): Error => cryptoError([{ code: 0x0308010c, library: 'digital envelope routines', reason: 'unsupported' }], '')
export const unknownCipher = (): Error => codedError(Error, 'ERR_CRYPTO_UNKNOWN_CIPHER', 'Unknown cipher')
export const invalidIv = (): TypeError => codedError(TypeError, 'ERR_CRYPTO_INVALID_IV', 'Invalid initialization vector')
export const invalidKeyLength = (): RangeError => codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYLEN', 'Invalid key length')
export const invalidMessageLength = (): RangeError => codedError(RangeError, 'ERR_CRYPTO_INVALID_MESSAGELEN', 'Invalid message length')
export const invalidTag = (message: string): TypeError => codedError(TypeError, 'ERR_CRYPTO_INVALID_AUTH_TAG', message)
export const invalidState = (operation?: string): Error =>
  codedError(Error, 'ERR_CRYPTO_INVALID_STATE', operation === undefined ? 'Invalid state' : `Invalid state for operation ${operation}`)
