// `crypto.publicEncrypt`, `privateDecrypt`, `privateEncrypt` and `publicDecrypt`: Node's arguments and key reading, over
// OpenSSL's own RSAES-OAEP and PKCS#1 v1.5 (../crypto-engine/), with its implicit rejection of a ciphertext whose v1.5
// padding is wrong. A failure OpenSSL reports comes out with its words, code and error stack.

import { Buffer } from 'buffer'
import { KeysFailure } from '../crypto-engine/keys-engine.js'
import { type RsaCrypt, rsaCrypt } from '../crypto-engine/keys-pkey.js'
import { codedError } from '../node-errors.js'
import { bytesOf as textOrBytes } from './crypto-bytes.js'
import { handleOf } from './crypto-key-handle.js'
import { isBinary, wrongType } from './crypto-key-object.js'
import { digestNamed } from './crypto-kdf-digests.js'
import { publicKeyFault } from './crypto-rsa-signature.js'
import { readKey } from './crypto-sign-oneshot.js'
import { OPENSSL, openssl } from './crypto-sign-failure.js'
import { validateString } from './crypto-kdf-args.js'

const PKCS1 = 1
const OAEP = 4

/** What `publicDecrypt` leaves in OpenSSL's error queue under the reason of a refused key, which `publicEncrypt` does not. */
const DECRYPT_STACK = ['error:030000EA:digital envelope routines::provider signature failure', 'error:1C880004:Provider routines::RSA lib']

/** Node's error for what the library queued: the oldest names it, and the rest are its stack, newest first. */
function failureOf (failure: KeysFailure): Error {
  const [first, ...rest] = failure.errors.map(({ code, library, reason }) => [code.toString(16).toUpperCase().padStart(8, '0'), library, reason] as const)
  if (first === undefined) return new Error('error:00000000:lib(0)::reason(0)')
  return openssl(first, rest.reverse().map(([hex, library, reason]) => `error:${hex}:${library}::${reason}`)).toSync()
}

type Name = 'publicEncrypt' | 'privateDecrypt' | 'privateEncrypt' | 'publicDecrypt'

const OPERATIONS: Readonly<Record<Name, { operation: RsaCrypt['operation'], secret: boolean, padding: number }>> = {
  publicEncrypt: { operation: 'encrypt', secret: false, padding: OAEP },
  privateDecrypt: { operation: 'decrypt', secret: true, padding: OAEP },
  privateEncrypt: { operation: 'sign', secret: true, padding: PKCS1 },
  publicDecrypt: { operation: 'verify_recover', secret: false, padding: PKCS1 }
}

function oaepDigestOf (name: unknown): string | undefined {
  if (name === undefined) return undefined
  validateString(name, 'key.oaepHash')
  const found = digestNamed(name)
  if (found?.hash === undefined) throw codedError(Error, 'ERR_OSSL_EVP_INVALID_DIGEST', 'Invalid digest used')
  return found.name
}

function member (name: Name): (options: unknown, buffer: unknown) => Buffer {
  const { operation, secret, padding } = OPERATIONS[name]
  return { [name]: (options: unknown, buffer: unknown): Buffer => {
    const key = readKey(options, secret ? 'private' : 'public', `crypto.${name}`)
    const given = (typeof options === 'object' && options !== null && !isBinary(options) ? options : {}) as Record<string, unknown>
    const asked = (given.padding || padding) as number
    const oaepDigest = oaepDigestOf(given.oaepHash)
    const encoding = given.encoding as string | undefined
    const label = given.oaepLabel === undefined ? undefined : textOrBytes(given.oaepLabel, 'key.oaepLabel', encoding)
    const data = textOrBytes(buffer, 'buffer', encoding)
    if (key.kind !== 'rsa' && key.kind !== 'rsa-pss') throw openssl(OPENSSL.unsupportedKeyType).toSync()
    const fault = secret ? undefined : publicKeyFault(key)
    if (fault !== undefined) throw openssl(fault, name === 'publicDecrypt' ? DECRYPT_STACK : []).toSync()
    // An RSA-PSS key signs with PSS alone: it neither encrypts nor takes another padding.
    if (key.kind === 'rsa-pss') throw openssl(operation === 'encrypt' || operation === 'decrypt' ? OPENSSL.pssCannotEncrypt : OPENSSL.illegalPadding).toSync()
    try {
      return Buffer.from(rsaCrypt(handleOf(key, secret)!, { operation, padding: asked, oaepDigest, label }, data))
    } catch (error) {
      if (error instanceof KeysFailure) throw failureOf(error)
      throw error
    }
  } }[name]!
}

export const publicEncrypt = member('publicEncrypt') as unknown as typeof import('node:crypto').publicEncrypt
export const privateDecrypt = member('privateDecrypt') as unknown as typeof import('node:crypto').privateDecrypt
export const privateEncrypt = member('privateEncrypt') as unknown as typeof import('node:crypto').privateEncrypt
export const publicDecrypt = member('publicDecrypt') as unknown as typeof import('node:crypto').publicDecrypt
