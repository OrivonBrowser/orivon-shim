// The arithmetic behind `crypto.generatePrime` and `crypto.checkPrime` (crypto-prime.ts): primality by trial division
// and Miller-Rabin, and the search for a prime, all over BigInt and the platform's `getRandomValues`.
//
// It is JavaScript, not OpenSSL: a test or a search takes time that grows quickly with the size, and nothing here is
// constant-time, so a secret is not to be tested with it. Every long step is a generator that yields between its
// units of work, so the callback forms can run in slices of the page's event loop and the synchronous forms drain
// the same generator.

import { codedError } from '../node-errors.js'

/** Bits of the largest integer a BigInt holds in the engine (V8): a longer prime is not representable. */
export const MAX_PRIME_BITS = 2 ** 30

/** The bound under which a number is tested by the first 13 primes as bases, which settles it exactly (Sorenson and Webster). */
const DETERMINISTIC_BELOW = 3_317_044_064_679_887_385_961_981n
const DETERMINISTIC_BASES: readonly bigint[] = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n]

/** Rounds beyond this change no answer: a composite survives 4^-rounds of them. It keeps `checks: 2 ** 31 - 1` from running for years. */
const MAX_ROUNDS = 4096

const SMALL_LIMIT = 2000
const SMALL_PRIMES: readonly number[] = (() => {
  const composite = new Uint8Array(SMALL_LIMIT + 1)
  const found: number[] = []
  for (let candidate = 2; candidate <= SMALL_LIMIT; candidate++) {
    if (composite[candidate] === 1) continue
    found.push(candidate)
    for (let multiple = candidate * candidate; multiple <= SMALL_LIMIT; multiple += candidate) composite[multiple] = 1
  }
  return found
})()
const SMALL_SET: ReadonlySet<number> = new Set(SMALL_PRIMES)

/** Runs of small primes multiplied while the product stays exact as a Number, so one BigInt remainder tests a whole run. */
const SMALL_RUNS: ReadonlyArray<{ readonly product: bigint, readonly primes: readonly number[] }> = (() => {
  const runs: Array<{ product: bigint, primes: number[] }> = []
  let current = { product: 1, primes: [] as number[] }
  for (const prime of SMALL_PRIMES) {
    if (current.product * prime > Number.MAX_SAFE_INTEGER) {
      runs.push({ product: BigInt(current.product), primes: current.primes })
      current = { product: 1, primes: [] }
    }
    current.product *= prime
    current.primes.push(prime)
  }
  runs.push({ product: BigInt(current.product), primes: current.primes })
  return runs
})()

export function bitLength (value: bigint): number {
  return value === 0n ? 0 : value.toString(2).length
}

/** The bytes as one unsigned big-endian integer. */
export function bigintOfBytes (bytes: Uint8Array): bigint {
  if (bytes.length === 0) return 0n
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return BigInt(`0x${hex}`)
}

/** The integer as exactly `length` big-endian bytes (it fits: the caller sized `length` from its bit length). */
export function bytesOfBigint (value: bigint, length: number): Uint8Array {
  const hex = value.toString(16).padStart(length * 2, '0')
  const bytes = new Uint8Array(length)
  for (let index = 0; index < length; index++) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  return bytes
}

/** `count` random bytes; `getRandomValues` refuses more than 65536 at a call. */
function randomBytes (count: number): Uint8Array {
  const bytes = new Uint8Array(count)
  for (let offset = 0; offset < count; offset += 65536) globalThis.crypto.getRandomValues(bytes.subarray(offset, Math.min(offset + 65536, count)))
  return bytes
}

/** A uniform integer in [0, 2^bits). */
export function randomBits (bits: number): bigint {
  const bytes = randomBytes(Math.ceil(bits / 8))
  const surplus = bytes.length * 8 - bits
  if (surplus > 0 && bytes.length > 0) bytes[0] = (bytes[0] as number) & (0xFF >> surplus)
  return bigintOfBytes(bytes)
}

/** A uniform integer in [0, limit): a draw of the limit's bit length, redrawn while it is not below. */
export function randomBelow (limit: bigint): bigint {
  const bits = bitLength(limit)
  for (;;) {
    const drawn = randomBits(bits)
    if (drawn < limit) return drawn
  }
}

function gcd (first: bigint, second: bigint): bigint {
  let a = first
  let b = second
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}

/** `base^exponent mod modulus`, scanning the exponent from its top bit. */
function modPow (base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n
  const factor = base % modulus
  for (const bit of exponent.toString(2)) {
    result = result * result % modulus
    if (bit === '1') result = result * factor % modulus
  }
  return result
}

/** Whether `value`, above the small primes, has one of them as a factor. */
function hasSmallFactor (value: bigint): boolean {
  for (const run of SMALL_RUNS) {
    const remainder = Number(value % run.product)
    for (const prime of run.primes) if (remainder % prime === 0) return true
  }
  return false
}

/** False when trial division alone shows `value` composite, true when it is a small prime or has no small factor. */
function survivesSieve (value: bigint): boolean {
  if (value <= SMALL_LIMIT) return SMALL_SET.has(Number(value))
  return !hasSmallFactor(value)
}

/** Whether `base` proves the odd `value` composite by the strong test. */
function isWitness (value: bigint, base: bigint): boolean {
  const lessOne = value - 1n
  const binary = lessOne.toString(2)
  const twos = binary.length - 1 - binary.lastIndexOf('1')
  let x = modPow(base, lessOne >> BigInt(twos), value)
  if (x === 1n || x === lessOne) return false
  for (let step = 1; step < twos; step++) {
    x = x * x % value
    if (x === lessOne) return false
    if (x === 1n) return true
  }
  return true
}

/**
 * Whether `value` is prime, as OpenSSL's `BN_check_prime` answers: trial division, then the strong test to base 2 and
 * to `rounds` random bases, which a composite passes with a probability of 4^-rounds at most. Below 3.3e24 the first
 * 13 primes as bases give the exact answer and `rounds` does not matter. It yields after each base.
 */
export function * isPrime (value: bigint, rounds: number): Generator<void, boolean> {
  if (value < 2n) return false
  if (!survivesSieve(value)) return false
  if (value <= SMALL_LIMIT) return true
  if (value < DETERMINISTIC_BELOW) {
    for (const base of DETERMINISTIC_BASES) {
      if (isWitness(value, base)) return false
      yield
    }
    return true
  }
  if (isWitness(value, 2n)) return false
  yield
  for (let round = 0; round < Math.min(rounds, MAX_ROUNDS); round++) {
    if (isWitness(value, 2n + randomBelow(value - 3n))) return false
    yield
  }
  return true
}

/** The rounds `checkPrime` runs for `checks: 0`: OpenSSL's choice, 64, and 128 above 2048 bits. */
export function defaultRounds (bits: number): number {
  return bits > 2048 ? 128 : 64
}

/** The rounds a prime just drawn at random is confirmed with: a random input fails them with far less than 2^-100 odds. */
function generationRounds (bits: number): number {
  return bits >= 512 ? 8 : 32
}

// What OpenSSL raises, as Node shows it: a plain Error carrying OpenSSL's message and no code.
const BITS_TOO_SMALL = 'error:01800076:bignum routines::bits too small'
const DIV_BY_ZERO = 'error:01800067:bignum routines::div by zero'
const MALLOC_FAILURE = 'error:078C0100:common libcrypto routines::malloc failure'

/** Whether `prime` (and, for a safe prime, (prime - 1) / 2) is prime, as far as `rounds` of testing show. */
function * isGeneratedPrime (prime: bigint, safe: boolean, rounds: number): Generator<void, boolean> {
  const half = (prime - 1n) / 2n
  if (!survivesSieve(prime) || (safe && !survivesSieve(half))) return false
  yield
  if (!safe) return yield * isPrime(prime, rounds)
  // The cheap strong test on each first, so the full rounds run only for a pair that may both be prime.
  if (!(yield * isPrime(half, 0)) || !(yield * isPrime(prime, 0))) return false
  return (yield * isPrime(half, rounds)) && (yield * isPrime(prime, rounds))
}

/** A prime of exactly `bits` bits whose top two bits are set, as OpenSSL draws one when it has no `add`. */
function * searchUnconstrained (bits: number, safe: boolean): Generator<void, bigint> {
  const rounds = generationRounds(bits)
  // A safe prime p = 2q + 1 has its top two bits set when q's do.
  const drawBits = safe ? bits - 1 : bits
  const top = 3n << BigInt(drawBits - 2)
  for (;;) {
    yield
    const drawn = randomBits(drawBits) | top | 1n
    const prime = safe ? 2n * drawn + 1n : drawn
    if (yield * isGeneratedPrime(prime, safe, rounds)) return prime
  }
}

/** Whether no prime p with p = rem mod add (and (p - 1) / 2 prime, when `safe`) exists, for a reason a small prime shows. */
function isBarren (add: bigint, rem: bigint, safe: boolean): boolean {
  if (add === 1n) return false
  if (gcd(add, rem) !== 1n) return true
  if (!safe) return false
  let shared = gcd(add, rem - 1n)
  while (shared % 2n === 0n) shared /= 2n
  if (shared > 1n) return true
  return add % 4n === 0n && rem % 4n !== 3n
}

/** The error of a request no prime of the size can answer: where OpenSSL goes on searching, or runs past the size. */
function noPrime (): RangeError & { code: string } {
  return codedError(RangeError, 'ERR_OUT_OF_RANGE', 'no prime of the requested size satisfies options.add and options.rem')
}

/**
 * A prime of exactly `bits` bits with p = rem mod add (and (p - 1) / 2 prime, when `safe`), found by walking the
 * numbers of that class from a random one and wrapping at the end of the size's range. OpenSSL walks past the range
 * instead (an 8-bit request for 3 mod 100 answers 503), so a request with no such prime throws here.
 */
function * searchInClass (bits: number, safe: boolean, add: bigint, rem: bigint): Generator<void, bigint> {
  const low = 1n << BigInt(bits - 1)
  const high = 1n << BigInt(bits)
  const first = low + ((rem - low) % add + add) % add
  if (first >= high) throw noPrime()
  const count = (high - 1n - first) / add + 1n
  if (count > 4096n && isBarren(add, rem, safe)) throw noPrime()
  const rounds = generationRounds(bits)
  let candidate = first + randomBelow(count) * add
  for (let tried = 0n; tried < count; tried++) {
    yield
    if (yield * isGeneratedPrime(candidate, safe, rounds)) return candidate
    candidate += add
    if (candidate >= high) candidate = first
  }
  throw noPrime()
}

export interface PrimeRequest {
  readonly bits: number
  readonly safe: boolean
  readonly add: bigint | undefined
  readonly rem: bigint | undefined
}

/**
 * A random prime as `request` asks. The size, `add` and `rem` are checked as Node checks them before this runs
 * (crypto-prime.ts); what it throws is what OpenSSL would, or `noPrime`.
 */
export function * searchPrime (request: PrimeRequest): Generator<void, bigint> {
  const { bits, safe, add, rem } = request
  if (bits < 2 || (add === undefined && safe && bits < 6 && bits !== 3)) throw new Error(BITS_TOO_SMALL)
  if (bits > MAX_PRIME_BITS) throw new Error(MALLOC_FAILURE)
  if (add === undefined) return yield * searchUnconstrained(bits, safe)
  if (add === 0n) throw new Error(DIV_BY_ZERO)
  // OpenSSL's defaults: p = 1 mod add, and p = 3 mod add for a safe prime.
  return yield * searchInClass(bits, safe, add, (rem ?? (safe ? 3n : 1n)) % add)
}
