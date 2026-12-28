// A private key protected by a passphrase, in the two forms OpenSSL writes: PKCS#8 `EncryptedPrivateKeyInfo` (PBES2,
// PBKDF2 with HMAC-SHA-256, 2048 iterations, an AES-CBC or 3DES-CBC cipher) and the older PEM with `Proc-Type` and
// `DEK-Info` headers (the key is `EVP_BytesToKey` of the passphrase with MD5). Reading takes any PBKDF2 hash the PBES2
// names; writing is the form Node 24 writes. The ciphers are the CBC ones `crypto-browserify` has.

import { Buffer } from 'buffer'
import cryptoBrowserify from 'crypto-browserify'
import { createCipheriv, createDecipheriv, getCiphers } from './crypto-ciphers.js'
import {
  INTEGER, OCTET_STRING, SEQUENCE, asBigInt, childrenOf, concatBytes, hasTag, integer, nullValue, objectId, objectIdOf, octetString,
  parseAsn1, sequence, writePem
} from './crypto-asn1.js'
import { pbkdf2Derive } from '../crypto-engine/keys-mac.js'
import { UnrecognisedKeyError, UnsupportedKeyError } from './crypto-key-encoding.js'

/** A wrong passphrase, or bytes that are no key once decrypted. */
export class BadDecryptError extends Error {}
/** A cipher name OpenSSL does not know. */
export class UnknownCipherError extends Error {}

interface CipherSpec { name: string, oid: string, keyLength: number, ivLength: number, pem: string }

const CIPHERS: CipherSpec[] = [
  { name: 'aes-128-cbc', oid: '2.16.840.1.101.3.4.1.2', keyLength: 16, ivLength: 16, pem: 'AES-128-CBC' },
  { name: 'aes-192-cbc', oid: '2.16.840.1.101.3.4.1.22', keyLength: 24, ivLength: 16, pem: 'AES-192-CBC' },
  { name: 'aes-256-cbc', oid: '2.16.840.1.101.3.4.1.42', keyLength: 32, ivLength: 16, pem: 'AES-256-CBC' },
  { name: 'des-ede3-cbc', oid: '1.2.840.113549.3.7', keyLength: 24, ivLength: 8, pem: 'DES-EDE3-CBC' }
]
const ALIASES: Record<string, string> = { aes128: 'aes-128-cbc', aes192: 'aes-192-cbc', aes256: 'aes-256-cbc', des3: 'des-ede3-cbc' }

const PBES2 = '1.2.840.113549.1.5.13'
const PBKDF2 = '1.2.840.113549.1.5.12'
const PRFS: Record<string, string> = {
  '1.2.840.113549.2.7': 'sha1', '1.2.840.113549.2.8': 'sha224', '1.2.840.113549.2.9': 'sha256', '1.2.840.113549.2.10': 'sha384', '1.2.840.113549.2.11': 'sha512'
}
const HMAC_SHA256 = '1.2.840.113549.2.9'
const ITERATIONS = 2048
/** The largest count OpenSSL reads: a signed 32-bit integer. */
const MOST_ITERATIONS = 0x7fffffff

/** The cipher `name` stands for, refused when this build lacks it and when no cipher has the name. */
export function cipherSpec (name: string): CipherSpec {
  const lower = name.toLowerCase()
  const spec = CIPHERS.find((candidate) => candidate.name === (ALIASES[lower] ?? lower))
  if (spec !== undefined) return spec
  if (getCiphers().some((known) => known.toLowerCase() === lower)) throw new UnsupportedKeyError(`the cipher ${name} for a protected key`)
  throw new UnknownCipherError(name)
}

const randomBytes = (count: number): Uint8Array => new Uint8Array(cryptoBrowserify.randomBytes(count))

function cbc (decrypt: boolean, spec: { name: string }, key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const make = decrypt ? createDecipheriv : createCipheriv
  try {
    const cipher = make(spec.name, key, iv)
    return new Uint8Array(Buffer.concat([cipher.update(data) as Buffer, cipher.final() as Buffer]))
  } catch (error) {
    if (decrypt) throw new BadDecryptError('bad decrypt')
    throw error
  }
}

/** The DER of an `EncryptedPrivateKeyInfo` holding `pkcs8`, protected by `passphrase` under `cipher`. */
export function encryptPkcs8 (pkcs8: Uint8Array, cipher: string, passphrase: Uint8Array): Uint8Array {
  const spec = cipherSpec(cipher)
  const salt = randomBytes(16)
  const iv = randomBytes(spec.ivLength)
  const key = new Uint8Array(cryptoBrowserify.pbkdf2Sync(passphrase as Buffer, salt as Buffer, ITERATIONS, spec.keyLength, 'sha256'))
  const encrypted = cbc(false, spec, key, iv, pkcs8)
  return sequence(
    sequence(
      objectId(PBES2),
      sequence(
        sequence(objectId(PBKDF2), sequence(octetString(salt), integer(BigInt(ITERATIONS)), sequence(objectId(HMAC_SHA256), nullValue()))),
        sequence(objectId(spec.oid), octetString(iv))
      )
    ),
    octetString(encrypted)
  )
}

/** The PKCS#8 inside an `EncryptedPrivateKeyInfo`. */
export function decryptPkcs8 (encryptedInfo: Uint8Array, passphrase: Uint8Array): Uint8Array {
  try {
    const [algorithm, data] = childrenOf(parseAsn1(encryptedInfo))
    const [scheme, parameters] = childrenOf(algorithm!)
    if (objectIdOf(scheme!) !== PBES2) throw new UnsupportedKeyError('a key protected by a PBES1 scheme')
    const [kdf, encryption] = childrenOf(parameters!)
    const [kdfId, kdfParameters] = childrenOf(kdf!)
    if (objectIdOf(kdfId!) !== PBKDF2) throw new UnsupportedKeyError('a key protected by a key derivation other than PBKDF2')
    const fields = childrenOf(kdfParameters!)
    const salt = fields[0]!.content
    const iterations = Number(asBigInt(fields[1]!))
    const prfField = fields.find((field) => field.tag === SEQUENCE)
    const hash = prfField === undefined ? 'sha1' : PRFS[objectIdOf(childrenOf(prfField)[0]!)]
    if (hash === undefined) throw new UnsupportedKeyError('a key protected by this PBKDF2 hash')
    const [cipherId, iv] = childrenOf(encryption!)
    const oid = objectIdOf(cipherId!)
    const spec = CIPHERS.find((candidate) => candidate.oid === oid)
    if (spec === undefined) throw new UnsupportedKeyError('a key protected by this cipher')
    const keyLength = fields.find((field) => field.tag === INTEGER && field !== fields[1])
    // The file names both: OpenSSL takes the cipher's own key length and a count that fits an int, and derives nothing else.
    if (iterations < 1 || iterations > MOST_ITERATIONS || (keyLength !== undefined && asBigInt(keyLength) !== BigInt(spec.keyLength))) throw new UnrecognisedKeyError('encrypted key')
    const key = pbkdf2Derive(hash, passphrase, salt, iterations, spec.keyLength)
    if (!hasTag(data, OCTET_STRING)) throw new UnrecognisedKeyError('encrypted key')
    return cbc(true, spec, key, iv!.content, data.content)
  } catch (error) {
    if (error instanceof UnsupportedKeyError || error instanceof BadDecryptError) throw error
    throw new UnrecognisedKeyError('encrypted key')
  }
}

/** OpenSSL's `EVP_BytesToKey` with MD5 and one round, which derives the key of the older PEM encryption. */
function bytesToKey (passphrase: Uint8Array, salt: Uint8Array, length: number): Uint8Array {
  const blocks: Uint8Array[] = []
  let last = new Uint8Array(0)
  for (let total = 0; total < length; total += 16) {
    last = new Uint8Array(cryptoBrowserify.createHash('md5').update(concatBytes(last, passphrase, salt) as Buffer).digest())
    blocks.push(last)
  }
  return concatBytes(...blocks).subarray(0, length)
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()

/** The PEM block `label` holding `der`, encrypted as OpenSSL's traditional format does. */
export function encryptPem (label: string, der: Uint8Array, cipher: string, passphrase: Uint8Array): string {
  const spec = cipherSpec(cipher)
  const iv = randomBytes(spec.ivLength)
  const encrypted = cbc(false, spec, bytesToKey(passphrase, iv.subarray(0, 8), spec.keyLength), iv, der)
  return writePem(label, encrypted, ['Proc-Type: 4,ENCRYPTED', `DEK-Info: ${spec.pem},${toHex(iv)}`])
}

/** The DER inside a traditional encrypted PEM block, given its `DEK-Info` header. */
export function decryptPem (dekInfo: string, body: Uint8Array, passphrase: Uint8Array): Uint8Array {
  const [name, ivHex] = dekInfo.split(',')
  const spec = CIPHERS.find((candidate) => candidate.pem === name?.trim().toUpperCase())
  if (spec === undefined) throw new UnsupportedKeyError('a key protected by this cipher')
  const iv = Uint8Array.from((ivHex ?? '').trim().match(/../g) ?? [], (pair) => parseInt(pair, 16))
  return cbc(true, spec, bytesToKey(passphrase, iv.subarray(0, 8), spec.keyLength), iv, body)
}
