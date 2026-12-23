// `crypto.pbkdf2` and `pbkdf2Sync`: Node's argument checks and errors over every digest Node derives with
// (crypto-kdf-digests.ts). The callback form hands SHA-1 and the SHA-2 digests of 256 bits and over to SubtleCrypto
// (600,000 rounds of sha256 take about 120 ms there and seconds in JavaScript); the rest of the callback form runs
// `@noble/hashes` in short slices between which the page runs, and `pbkdf2Sync` runs OpenSSL's (crypto-engine/).

import { pbkdf2Async as deriveAsync } from '@noble/hashes/pbkdf2.js'
import { Buffer } from 'buffer'
import { pbkdf2Derive } from '../crypto-engine/keys-mac.js'
import { codedError } from '../node-errors.js'
import { queueFromEventLoop } from '../uncaught.js'
import { bytesOf, validateFunction, validateInt32, validateString } from './crypto-kdf-args.js'
import { digestNamed, type Digest } from './crypto-kdf-digests.js'

interface Given { password: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, iterations: number, keylen: number, digest: string }

/** Node's `check`: what both forms validate before they do anything. */
function check (password: unknown, salt: unknown, iterations: unknown, keylen: unknown, digest: unknown): Given {
  validateString(digest, 'digest')
  const passwordBytes = bytesOf(password, 'password')
  const saltBytes = bytesOf(salt, 'salt')
  validateInt32(iterations, 'iterations', 1)
  validateInt32(keylen, 'keylen', 0)
  return { password: passwordBytes, salt: saltBytes, iterations, keylen, digest }
}

/** The digest as Node's job takes it when it is made: a name it knows no digest by is refused then. */
function digestOf (name: string): Digest {
  const found = digestNamed(name)
  if (found === undefined) throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${name}`)
  return found
}

/** Node derives nothing of zero bytes, and nothing with a digest its provider will not run. */
const derivingFailed = (): Error => new Error('Deriving bits failed')

const bufferOf = (bytes: Uint8Array): Buffer => Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength)

export function pbkdf2Sync (password: unknown, salt: unknown, iterations: unknown, keylen: unknown, digest: unknown): Buffer {
  const given = check(password, salt, iterations, keylen, digest)
  const { hash, name } = digestOf(given.digest)
  if (hash === undefined || given.keylen === 0) throw derivingFailed()
  return bufferOf(pbkdf2Derive(name, given.password, given.salt, given.iterations, given.keylen))
}

async function bits (given: Given, found: Digest): Promise<Buffer> {
  const { hash, subtle: name } = found
  if (hash === undefined || given.keylen === 0) throw derivingFailed()
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle as SubtleCrypto | undefined
  if (name !== undefined && subtle !== undefined && given.keylen <= 0x1fffffff) {
    try {
      const key = await subtle.importKey('raw', given.password, 'PBKDF2', false, ['deriveBits'])
      return Buffer.from(await subtle.deriveBits({ name: 'PBKDF2', hash: name, salt: given.salt, iterations: given.iterations }, key, given.keylen * 8))
    } catch {
      // A platform that will not derive with these bytes leaves it to the JavaScript below.
    }
  }
  return bufferOf(await deriveAsync(hash, given.password, given.salt, { c: given.iterations, dkLen: given.keylen }))
}

export function pbkdf2 (password: unknown, salt: unknown, iterations: unknown, keylen: unknown, digest: unknown, callback?: unknown): void {
  let done = callback
  let name = digest
  if (typeof digest === 'function') {
    done = digest
    name = undefined
  }
  const given = check(password, salt, iterations, keylen, name)
  validateFunction(done, 'callback')
  const found = digestOf(given.digest)
  const answer = done as (error: Error | null, key?: Buffer) => void
  bits(given, found).then(
    (key) => { queueFromEventLoop(() => { answer(null, key) }) },
    (error: unknown) => { queueFromEventLoop(() => { answer(error instanceof Error ? error : derivingFailed()) }) }
  )
}

Object.defineProperty(pbkdf2, 'name', { value: 'pbkdf2', configurable: true })
Object.defineProperty(pbkdf2Sync, 'name', { value: 'pbkdf2Sync', configurable: true })
