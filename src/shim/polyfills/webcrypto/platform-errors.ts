// The platform's rejections as Node 24.11.1 words them: its name, message and `cause.code` for the same failure.
// Chromium's Web Crypto words each its own way, several with no message at all. A rejection is recognised by what
// Chromium says, so one that is Node's already (the platform the unit tests run on) passes unchanged.

import { codedError } from '../../node-errors.js'
import { decodeAsymmetricDer } from '../crypto-key-encoding.js'
import { dataError, invalidAccessError, operationError, syntaxError } from './errors.js'
import type { NormalizedAlgorithm, ShimKeyFormat } from './registry.js'

export interface Asked {
  readonly operation: 'generateKey' | 'importKey' | 'deriveBits' | 'encrypt' | 'decrypt' | 'sign' | 'verify' | 'wrapKey' | 'unwrapKey' | 'digest'
  readonly algorithm: NormalizedAlgorithm
  readonly format?: ShimKeyFormat
  readonly data?: Uint8Array | JsonWebKey
}

export const FAILED = 'The operation failed for an operation-specific reason'

export const failed = (cause: unknown): DOMException => operationError(FAILED, cause)

export const ivRefused = (): DOMException => failed(codedError(TypeError, 'ERR_CRYPTO_INVALID_IV', 'Invalid initialization vector'))

const invalidJwk = (message: string): DOMException => dataError('Invalid keyData', codedError(TypeError, 'ERR_CRYPTO_INVALID_JWK', message))

/** The cause of a failure Node gives no code: a plain `Error`, where a `DOMException` has the number 0 for one. */
const plain = (error: DOMException): Error => new Error(error.message === '' ? 'Cipher job failed' : error.message)

const rawLength = (name: string): string => `${name} raw keys must be exactly 32-bytes`

/** How Node names a key of this algorithm in "Unsupported key usage for ... key". */
function keyPhrase ({ operation, algorithm: { name } }: Asked): string {
  if (name.startsWith('AES-')) return 'an AES'
  const generating = operation === 'generateKey'
  if (name === 'HMAC') return generating ? 'an HMAC' : 'HMAC'
  if (name.startsWith('RSA')) return generating ? 'a RSA' : `an ${name}`
  return `${generating ? 'an' : 'a'} ${name}`
}

function emptyUsages ({ operation, format, data }: Asked): DOMException {
  if (operation === 'generateKey') return syntaxError('Usages cannot be empty when creating a key.')
  const secret = format === 'raw' || format === 'raw-secret' || (format === 'jwk' && (data as JsonWebKey).kty === 'oct')
  return syntaxError(`Usages cannot be empty when importing a ${secret ? 'secret' : 'private'} key.`)
}

/** A DER key Chromium refuses without saying why: one of another algorithm's, or one that is no key. */
function badDer ({ algorithm, format, data }: Asked): DOMException {
  if (format !== 'spki' && format !== 'pkcs8') return dataError('Invalid keyData')
  const der = data as Uint8Array
  try {
    const decoded = decodeAsymmetricDer(der.slice())
    if ('key' in decoded) {
      const { kind } = decoded.key
      const wanted = algorithm.name.startsWith('RSA') ? 'rsa' : algorithm.name.startsWith('EC') ? 'ec' : algorithm.name.toLowerCase()
      if (kind !== wanted) return dataError('Invalid key type')
    }
  } catch {
    // Bytes that are no key.
  }
  // A private key that does not open with a SEQUENCE is what OpenSSL calls a wrong tag.
  const wrongTag = format === 'pkcs8' && der[0] !== 0x30
  return dataError('Invalid keyData', wrongTag ? codedError(Error, 'ERR_OSSL_ASN1_WRONG_TAG', 'error:068000A8:asn1 encoding routines::wrong tag') : new Error('Failed to read asymmetric key'))
}

export function nodeError (error: unknown, asked: Asked): unknown {
  if (!(error instanceof DOMException)) return error
  const { message, name } = error
  const { operation, algorithm: { name: algorithm }, data } = asked
  const has = (text: string): boolean => message.includes(text)
  if (message === '') {
    if (name === 'DataError') return badDer(asked)
    return name === 'OperationError' ? failed(plain(error)) : error
  }
  if (has('provided data is too small') && !message.endsWith('.')) {
    if (algorithm !== 'AES-KW') return operationError('The provided data is too small.')
    return operation === 'unwrapKey' && (data as Uint8Array | undefined)?.length === 0 ? dataError('Invalid key length') : failed(plain(error))
  }
  if (has('too large for the counter length') || has('AES-KW input data length is invalid') || has('modulus length must be') || has('must be either 3 or 65537')) return failed(plain(error))
  if (has('AES key data must be')) return dataError('Invalid key length')
  if (has('required JWK member "kty"')) return dataError('Invalid keyData')
  if (has('required JWK member')) return invalidJwk(algorithm.startsWith('EC') ? 'Invalid JWK EC key' : 'Invalid JWK secret key format')
  if (has('JWK "kty" member was not')) return dataError('Invalid JWK "kty" Parameter')
  if (has('JWK "alg" member was inconsistent')) return dataError('JWK "alg" does not match the requested algorithm')
  if (has('"ext" member of the JWK')) return dataError('JWK "ext" Parameter and extractable mismatch')
  if (has('JWK "key_ops" member was inconsistent')) return dataError('Key operations and usage mismatch')
  if (has('JWK "use" member was inconsistent')) return dataError('Invalid JWK "use" Parameter')
  if (has('JWK\'s "crv" member')) return dataError('JWK "crv" does not match the requested algorithm')
  if (has('member defines an octet string')) {
    return algorithm.startsWith('EC') ? invalidJwk('Invalid JWK EC key') : dataError('Invalid keyData', dataError(rawLength(algorithm)))
  }
  if (has('key data must be 256 bits')) return dataError(rawLength(algorithm))
  if (has('different curve than requested')) return dataError('Named curve mismatch')
  if (has('for a different named curve')) return invalidAccessError('Named curve mismatch')
  if (has('using the specified key usages')) return syntaxError(`Unsupported key usage for ${keyPhrase(asked)} key`)
  if (has('Usages cannot be empty')) return emptyUsages(asked)
  if (has('HMAC key data must not be empty')) return dataError('Zero-length key is not supported')
  if (has('HMAC key length must be')) return dataError('Invalid key length')
  if (has('No length was specified')) return operationError('length cannot be null')
  if (has('length provided for HKDF is too large')) return failed(codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYLEN', 'Invalid key length'))
  if (has('multiple of 8 bits')) return operationError('length must be a multiple of 8')
  if (has('ECDH key derivation is too large') || has('for X25519 is too large')) return operationError('derived bit length is too small')
  return error
}

/** `run`, its rejection worded as Node's. */
export async function asNode<T> (asked: Asked, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw nodeError(error, asked)
  }
}
