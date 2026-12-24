// `crypto.DiffieHellman`, `DiffieHellmanGroup` and the functions that make them: Node's arguments, encodings and
// errors, and OpenSSL's rules (which keys it refuses, how long a private key it draws, the flags of `verifyError`),
// with the exponentiation done by OpenSSL compiled to WebAssembly (../crypto-engine/keys-bn.ts). A safe prime asked
// for by size, and the primality behind `verifyError`, are computed in BigInt (crypto-prime-math.ts).

import { Buffer } from 'buffer'
import cryptoBrowserify from 'crypto-browserify'
import { invalidArgType } from '../arg-errors.js'
import { modPow } from '../crypto-engine/keys-bn.js'
import { codedError } from '../node-errors.js'
import { bytesOf, encodeBytes, isEncodingName } from './crypto-bytes.js'
import { bigintOfBytes, bitLength, bytesOfBigint, defaultRounds, isPrime, randomBelow, randomBits } from './crypto-prime-math.js'
import { generatePrimeSync } from './crypto-prime.js'
import { isAnyArrayBuffer } from './brand-checks.js'
import { openssl } from './crypto-sign-failure.js'

const MODULUS_TOO_SMALL = ['0280007E', 'Diffie-Hellman routines', 'modulus too small'] as const
const BAD_GENERATOR = ['02800065', 'Diffie-Hellman routines', 'bad generator'] as const

/** The sizes OpenSSL takes a modulus in, in bits. */
const SMALLEST = 512
const LARGEST = 10_000

/** The groups OpenSSL knows by their numbers, by the modulus's bytes: how many bits its private keys have. */
const PRIVATE_BITS: Readonly<Record<number, number>> = { 192: 200, 256: 225, 384: 275, 512: 325, 768: 375, 1024: 400 }
const NAMED = ['modp5', 'modp14', 'modp15', 'modp16', 'modp17', 'modp18']
const GROUPS = ['modp1', 'modp2', ...NAMED]

/** `createDiffieHellman(size)` draws p with `p % add == rem`, which OpenSSL picks by the generator. */
const PRIME_SHAPE: Readonly<Record<number, readonly [add: bigint, rem: bigint]>> = { 2: [24n, 23n], 5: [60n, 59n] }

const ONE_OF = 'one of type number or string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView'

interface Handle {
  readonly prime: Uint8Array
  readonly generator: Uint8Array
  /** The bits of a private key where the modulus is a known group's with generator 2, else undefined. */
  readonly named: number | undefined
  priv: Uint8Array | undefined
  pub: Uint8Array | undefined
}

const handles = new WeakMap<object, Handle>()

/** The state behind a Diffie-Hellman object, or the TypeError a method called on anything else raises. */
function handleOf (self: unknown, method: string): Handle {
  const handle = typeof self === 'object' && self !== null ? handles.get(self) : undefined
  if (handle === undefined) throw new TypeError(`Cannot read properties of undefined (reading '${method}')`)
  return handle
}

const primeOfGroup = (name: string): Buffer => Buffer.from(cryptoBrowserify.getDiffieHellman(name).getPrime() as unknown as Uint8Array)

/** A number's bytes without the zeros in front of them. */
function minimal (bytes: Uint8Array): Uint8Array {
  let start = 0
  while (start < bytes.length && bytes[start] === 0) start++
  return Uint8Array.from(bytes.subarray(start))
}

const numberBytes = (value: bigint): Uint8Array => value === 0n ? new Uint8Array(0) : minimal(bytesOfBigint(value, Math.ceil(bitLength(value) / 8)))

function namedBits (prime: Uint8Array, generator: Uint8Array): number | undefined {
  if (generator.length !== 1 || generator[0] !== 2) return undefined
  const bits = PRIVATE_BITS[prime.length]
  if (bits === undefined) return undefined
  return NAMED.some((name) => primeOfGroup(name).equals(Buffer.from(prime))) ? bits : undefined
}

/** Whether OpenSSL computes with this modulus at all. */
function usable (prime: Uint8Array): boolean {
  const bits = bitLength(bigintOfBytes(prime))
  return bits >= SMALLEST && bits <= LARGEST && ((prime.at(-1) as number) & 1) === 1
}

function primality (value: bigint): boolean {
  const steps = isPrime(value, defaultRounds(bitLength(value)))
  for (;;) {
    const step = steps.next()
    if (step.done === true) return step.value
  }
}

/** The flags `DH_check` sets. */
function check (handle: Handle): number {
  if (handle.named !== undefined) return 0
  const p = bigintOfBytes(handle.prime)
  const g = bigintOfBytes(handle.generator)
  const bits = bitLength(p)
  let flags = 0
  if (g <= 1n || g >= p - 1n) flags |= 8
  if (bits < SMALLEST) flags |= 128
  if (bits > LARGEST) flags |= 256
  if ((p & 1n) === 0n || !primality(p)) flags |= 1
  else if (!primality((p - 1n) / 2n)) flags |= 2
  return flags
}

/** `verifyError` is Node's own property of each object; the check behind it runs at the first read. */
function define (self: object, prime: Uint8Array, generator: Uint8Array, safe = false): void {
  const handle: Handle = { prime, generator, named: namedBits(prime, generator), priv: undefined, pub: undefined }
  handles.set(self, handle)
  let flags = safe ? 0 : undefined
  const verifyError = { enumerable: true, get: () => (flags ??= check(handle)) }
  // orivon:locked-global -- a property of this Diffie-Hellman object, read-only as Node's is, and of no global.
  Object.defineProperty(self, 'verifyError', verifyError)
}

function int32 (value: number, name: string): number {
  if (!Number.isInteger(value)) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be an integer. Received ${String(value)}`)
  if (value < -(2 ** 31) || value >= 2 ** 31) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be >= -2147483648 && <= 2147483647. Received ${String(value)}`)
  return value
}

const isBytes = (value: unknown): boolean => ArrayBuffer.isView(value) || isAnyArrayBuffer(value)

const invalidParameters = (): Error => codedError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Invalid DH parameters')

/** A modulus of `size` bits and the generator: a safe prime drawn here, as OpenSSL's generation draws one. */
function generated (size: number, generator: unknown): readonly [Uint8Array, Uint8Array] {
  if (typeof generator !== 'number') throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Second argument must be an int32')
  if (size < 2) throw openssl(MODULUS_TOO_SMALL).toSync()
  if (generator < 2) throw openssl(BAD_GENERATOR).toSync()
  if (size < SMALLEST || size > LARGEST) throw invalidParameters()
  const [add, rem] = PRIME_SHAPE[generator] ?? [12n, 11n]
  const prime = generatePrimeSync(size, { safe: true, bigint: true, add, rem }) as bigint
  return [numberBytes(prime), numberBytes(BigInt(generator))]
}

/** A modulus and a generator the caller gave. */
function given (prime: Uint8Array, generator: unknown): readonly [Uint8Array, Uint8Array] {
  const p = minimal(prime)
  if (p.length === 0) throw codedError(Error, 'ERR_CRYPTO_INVALID_STATE', 'p is null')
  if (typeof generator === 'number') {
    if (generator < 2) throw openssl(BAD_GENERATOR).toSync()
    return [p, numberBytes(BigInt(generator))]
  }
  const g = minimal(bytesOf(generator, 'generator'))
  if (g.length === 0 || (g.length === 1 && g[0] === 1)) throw openssl(BAD_GENERATOR).toSync()
  return [p, g]
}

export interface DiffieHellmanInstance {
  readonly verifyError: number
  generateKeys: (encoding?: unknown) => Buffer | string
  computeSecret: (key: unknown, inputEncoding?: unknown, outputEncoding?: unknown) => Buffer | string
  getPrime: (encoding?: unknown) => Buffer | string
  getGenerator: (encoding?: unknown) => Buffer | string
  getPublicKey: (encoding?: unknown) => Buffer | string
  getPrivateKey: (encoding?: unknown) => Buffer | string
  setPublicKey: (key: unknown, encoding?: unknown) => DiffieHellmanInstance
  setPrivateKey: (key: unknown, encoding?: unknown) => DiffieHellmanInstance
}

type Factory<Arguments extends unknown[]> = ((...args: Arguments) => DiffieHellmanInstance) & (new (...args: Arguments) => DiffieHellmanInstance) & { prototype: DiffieHellmanInstance }

// Functions with their methods on the prototype, as Node writes them: callable without `new`, their methods own and enumerable.
// Declarations, so that a bundler keeps their names.
function DiffieHellman (this: unknown, sizeOrKey: unknown, keyEncoding?: unknown, generator?: unknown, genEncoding?: unknown): unknown {
  if (!(this instanceof DiffieHellman)) return Reflect.construct(DiffieHellman, [sizeOrKey, keyEncoding, generator, genEncoding])
  if (typeof sizeOrKey !== 'number' && typeof sizeOrKey !== 'string' && !isBytes(sizeOrKey)) {
    throw invalidArgType('sizeOrKey', ONE_OF, sizeOrKey)
  }
  if (typeof sizeOrKey === 'number') int32(sizeOrKey, 'sizeOrKey')
  if (keyEncoding && !isEncodingName(keyEncoding) && keyEncoding !== 'buffer') {
    genEncoding = generator
    generator = keyEncoding
    keyEncoding = false
  }
  const key = typeof sizeOrKey === 'number' ? sizeOrKey : bytesOf(sizeOrKey, 'sizeOrKey', keyEncoding)
  if (!generator) generator = 2
  else if (typeof generator === 'number') int32(generator, 'generator')
  else if (typeof generator === 'string') generator = bytesOf(generator, 'generator', genEncoding)
  else if (!isBytes(generator)) throw invalidArgType('generator', ONE_OF, generator)
  if (typeof key === 'number') define(this as object, ...generated(key, generator), generator === 2 || generator === 5)
  else define(this as object, ...given(key, generator))
  return this
}

function DiffieHellmanGroup (this: unknown, name: unknown): unknown {
  if (!(this instanceof DiffieHellmanGroup)) return Reflect.construct(DiffieHellmanGroup, [name])
  if (typeof name !== 'string') throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Group name must be a string')
  const group = GROUPS.find((each) => each === name.toLowerCase())
  if (group === undefined) throw codedError(Error, 'ERR_CRYPTO_UNKNOWN_DH_GROUP', 'Unknown DH group')
  define(this as object, Uint8Array.from(primeOfGroup(group)), Uint8Array.of(2), true)
  return this
}

const DH = DiffieHellman as unknown as Factory<[sizeOrKey?: unknown, keyEncoding?: unknown, generator?: unknown, genEncoding?: unknown]>
const Group = DiffieHellmanGroup as unknown as Factory<[name?: unknown]>
export { DH as DiffieHellman, Group as DiffieHellmanGroup }

export function createDiffieHellman (sizeOrKey: unknown, keyEncoding?: unknown, generator?: unknown, genEncoding?: unknown): DiffieHellmanInstance {
  return new DH(sizeOrKey, keyEncoding, generator, genEncoding)
}

export function createDiffieHellmanGroup (name: unknown): DiffieHellmanInstance {
  return new Group(name)
}

function missing (which: 'public' | 'private'): Error {
  return codedError(Error, 'ERR_CRYPTO_INVALID_STATE', `No ${which} key - did you forget to generate one?`)
}

function newPrivateKey (handle: Handle): Uint8Array {
  if (handle.named !== undefined) return numberBytes(randomBelow((1n << BigInt(handle.named)) - 1n) + 1n)
  const bits = bitLength(bigintOfBytes(handle.prime)) - 1
  return numberBytes(randomBits(bits) | (1n << BigInt(bits - 1)))
}

DH.prototype.generateKeys = function dhGenerateKeys (this: DiffieHellmanInstance, encoding?: unknown) {
  const handle = handleOf(this, 'generateKeys')
  if (!usable(handle.prime)) throw codedError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Key generation failed')
  handle.priv ??= newPrivateKey(handle)
  handle.pub = minimal(modPow(handle.generator, handle.priv, handle.prime))
  return encodeBytes(handle.pub, encoding)
}

/** OpenSSL's `DH_check_pub_key`: from 2 to p - 2, and in the group's subgroup where the group is known. */
function refusePublicKey (handle: Handle, key: Uint8Array): void {
  const y = bigintOfBytes(key)
  const p = bigintOfBytes(handle.prime)
  if (y <= 1n) throw codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYLEN', 'Supplied key is too small')
  if (y >= p - 1n) throw codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYLEN', 'Supplied key is too large')
  if (handle.named === undefined) return
  if (bigintOfBytes(modPow(key, numberBytes((p - 1n) / 2n), handle.prime)) !== 1n) throw codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYTYPE', 'Unspecified validation error')
}

DH.prototype.computeSecret = function dhComputeSecret (this: DiffieHellmanInstance, key: unknown, inputEncoding?: unknown, outputEncoding?: unknown) {
  const handle = handleOf(this, 'computeSecret')
  const other = minimal(bytesOf(key, 'key', inputEncoding))
  refusePublicKey(handle, other)
  let secret: Uint8Array
  // Where OpenSSL computes nothing Node answers all zeros for a modulus too small and no bytes otherwise.
  if (bitLength(bigintOfBytes(handle.prime)) < SMALLEST) secret = new Uint8Array(handle.prime.length)
  else if (handle.priv === undefined || !usable(handle.prime)) secret = new Uint8Array(0)
  else secret = modPow(other, handle.priv, handle.prime)
  return encodeBytes(secret, outputEncoding)
}

DH.prototype.getPrime = function dhGetPrime (this: DiffieHellmanInstance, encoding?: unknown) {
  return encodeBytes(handleOf(this, 'getPrime').prime, encoding)
}

DH.prototype.getGenerator = function dhGetGenerator (this: DiffieHellmanInstance, encoding?: unknown) {
  return encodeBytes(handleOf(this, 'getGenerator').generator, encoding)
}

DH.prototype.getPublicKey = function dhGetPublicKey (this: DiffieHellmanInstance, encoding?: unknown) {
  const { pub } = handleOf(this, 'getPublicKey')
  if (pub === undefined) throw missing('public')
  return encodeBytes(pub, encoding)
}

DH.prototype.getPrivateKey = function dhGetPrivateKey (this: DiffieHellmanInstance, encoding?: unknown) {
  const { priv } = handleOf(this, 'getPrivateKey')
  if (priv === undefined) throw missing('private')
  return encodeBytes(priv, encoding)
}

// A group has the methods above and no setters.
for (const method of ['generateKeys', 'computeSecret', 'getPrime', 'getGenerator', 'getPublicKey', 'getPrivateKey'] as const) {
  (Group.prototype as unknown as Record<string, unknown>)[method] = DH.prototype[method]
}

/** A key that is set: its number's bytes, and none where no byte was given. */
function keyOf (key: unknown, encoding: unknown): Uint8Array | undefined {
  const bytes = bytesOf(key, 'key', encoding)
  return bytes.length === 0 ? undefined : minimal(bytes)
}

DH.prototype.setPublicKey = function setPublicKey (this: DiffieHellmanInstance, key: unknown, encoding?: unknown) {
  handleOf(this, 'setPublicKey').pub = keyOf(key, encoding)
  return this
}

DH.prototype.setPrivateKey = function setPrivateKey (this: DiffieHellmanInstance, key: unknown, encoding?: unknown) {
  handleOf(this, 'setPrivateKey').priv = keyOf(key, encoding)
  return this
}
