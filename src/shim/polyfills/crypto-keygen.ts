// `crypto.generateKey`, `generateKeySync`, `generateKeyPair` and `generateKeyPairSync`: Node's argument checks and errors
// (crypto-keygen-args.ts) over keys made from the platform's random source, in JavaScript (crypto-rsa-generation.ts for
// RSA). A secret key is random bytes; an EC key a random scalar and its public point; an Ed25519 key a random seed; an
// X25519 key a random scalar clamped as RFC 7748 says; an RSA key two primes. What comes back is a `KeyObject` or, where the
// call asked for an encoding, what `KeyObject#export` writes for it.
//
// The synchronous forms return when the key is made, so an RSA key of 4096 bits holds the page for seconds. The callback
// forms give the page back to its event loop while they search, and ask Web Crypto for an RSA key's primes where it can.
// Nothing here is constant-time.

import { queueFromEventLoop } from '../uncaught.js'
import { bigIntToBytes, bytesToBigInt } from './crypto-asn1.js'
import { type Curve, ed25519PublicKey, publicPoint, x25519PublicKey } from './crypto-curves.js'
import { type AsymmetricKey, publicPart } from './crypto-key-encoding.js'
import { curve448PublicKey, curve448Seed, pqGenerate } from './crypto-pq-algorithms.js'
import { type KeyObject, asymmetricKeyObject, secretKeyObject } from './crypto-key-object.js'
import {
  type EncodingPlan, type PairPlan, type PairSpec, jobProblem, planKeyPair, planSecretKey, validateFunction
} from './crypto-keygen-args.js'
import { type RsaMaterial, generateRsaAsync, generateRsaSync } from './crypto-rsa-generation.js'

/** `count` random bytes from the platform, which gives 65536 a call at most. */
export function randomBytes (count: number): Uint8Array {
  const bytes = new Uint8Array(count)
  for (let at = 0; at < count; at += 65_536) globalThis.crypto.getRandomValues(bytes.subarray(at, at + 65_536))
  return bytes
}

/** A scalar of `curve` drawn uniformly from 1 to n - 1, as bytes of the curve's size. */
export function randomScalar (curve: Curve): Uint8Array {
  const bits = curve.n.toString(2).length
  const length = Math.ceil(bits / 8)
  for (;;) {
    const bytes = randomBytes(length)
    bytes[0] = bytes[0]! & (0xff >> (length * 8 - bits))
    const value = bytesToBigInt(bytes)
    if (value >= 1n && value < curve.n) return bigIntToBytes(value, curve.size)
  }
}

function privateKeyOf (spec: PairSpec, rsa: RsaMaterial | undefined): AsymmetricKey {
  switch (spec.kind) {
    case 'rsa':
      return { kind: 'rsa', ...rsa! }
    case 'rsa-pss':
      return spec.pss === undefined ? { kind: 'rsa-pss', ...rsa! } : { kind: 'rsa-pss', ...rsa!, pss: spec.pss }
    case 'ec': {
      const d = randomScalar(spec.curve)
      return { kind: 'ec', curve: spec.curve, point: publicPoint(spec.curve, d), d }
    }
    case 'ed25519': {
      const seed = randomBytes(32)
      return { kind: 'ed25519', publicKey: ed25519PublicKey(seed), seed }
    }
    case 'x25519': {
      const scalar = randomBytes(32)
      scalar[0] = scalar[0]! & 248
      scalar[31] = (scalar[31]! & 127) | 64
      return { kind: 'x25519', publicKey: x25519PublicKey(scalar), seed: scalar }
    }
    case 'ed448':
    case 'x448': {
      const seed = curve448Seed(spec.kind)
      return { kind: spec.kind, publicKey: curve448PublicKey(spec.kind, seed), seed }
    }
    default:
      return { kind: spec.kind, ...pqGenerate(spec.kind) }
  }
}

/** What `KeyObject#export` writes for one of the encodings a call asked for. */
function written (key: KeyObject, encoding: EncodingPlan): unknown {
  const options = encoding.format === 'jwk' ? { format: 'jwk' } : { format: encoding.format, type: encoding.type, cipher: encoding.cipher, passphrase: encoding.passphrase }
  return (key as unknown as { export: (options: object) => unknown }).export(options)
}

/** The pair a call returns: key objects, or each key as the encoding asked for it. */
function pairOf (plan: PairPlan, key: AsymmetricKey): { publicKey: unknown, privateKey: unknown } {
  const publicObject = asymmetricKeyObject('public', publicPart(key))
  const privateObject = asymmetricKeyObject('private', key)
  return {
    publicKey: plan.publicEncoding === undefined ? publicObject : written(publicObject, plan.publicEncoding),
    privateKey: plan.privateEncoding === undefined ? privateObject : written(privateObject, plan.privateEncoding)
  }
}

const isRsa = (spec: PairSpec): spec is Extract<PairSpec, { modulusLength: number }> => spec.kind === 'rsa' || spec.kind === 'rsa-pss'

export function generateKeySync (type: unknown, options?: unknown): KeyObject {
  return secretKeyObject(randomBytes(planSecretKey(type, options)))
}

export function generateKey (type: unknown, options: unknown, callback?: unknown): void {
  if (typeof options === 'function') {
    callback = options
    options = undefined
  }
  validateFunction(callback, 'callback')
  const length = planSecretKey(type, options)
  const finish = callback as (error: Error | null, key?: KeyObject) => void
  queueFromEventLoop(() => { finish(null, secretKeyObject(randomBytes(length))) })
}

export function generateKeyPairSync (type: unknown, options?: unknown): { publicKey: unknown, privateKey: unknown } {
  const plan = planKeyPair(type, options)
  const problem = jobProblem(plan)
  if (problem !== undefined) throw problem
  return pairOf(plan, privateKeyOf(plan.spec, isRsa(plan.spec) ? generateRsaSync(plan.spec.modulusLength, plan.spec.publicExponent) : undefined))
}

export function generateKeyPair (type: unknown, options: unknown, callback?: unknown): void {
  if (typeof options === 'function') {
    callback = options
    options = undefined
  }
  validateFunction(callback, 'callback')
  const plan = planKeyPair(type, options)
  const finish = callback as (error: Error | null, publicKey?: unknown, privateKey?: unknown) => void
  void (async () => {
    try {
      await Promise.resolve()
      const problem = jobProblem(plan)
      if (problem !== undefined) throw problem
      const rsa = isRsa(plan.spec) ? await generateRsaAsync(plan.spec.modulusLength, plan.spec.publicExponent) : undefined
      const { publicKey, privateKey } = pairOf(plan, privateKeyOf(plan.spec, rsa))
      queueFromEventLoop(() => { finish(null, publicKey, privateKey) })
    } catch (error) {
      queueFromEventLoop(() => { finish(error as Error) })
    }
  })()
}

// `util.promisify(crypto.generateKeyPair)` resolves with both keys, as an object, in Node. Node keeps that in a symbol of its
// own that no script can reach, so the form is given here the way the shim's other callbacks that make two values give it.
// A plain assignment under the registry symbol, as child_process.exec does.
const PROMISIFY_CUSTOM = Symbol.for('nodejs.util.promisify.custom')
;(generateKeyPair as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM] = async (type: unknown, options?: unknown): Promise<{ publicKey: unknown, privateKey: unknown }> =>
  await new Promise((resolve, reject) => {
    generateKeyPair(type, options, (error: Error | null, publicKey?: unknown, privateKey?: unknown) => {
      if (error !== null && error !== undefined) reject(error)
      else resolve({ publicKey, privateKey })
    })
  })
