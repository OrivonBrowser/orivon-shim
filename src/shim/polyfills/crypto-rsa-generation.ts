// RSA key generation: two random primes found by a sieve and the Miller-Rabin test over `bigint`, the rest of the key
// worked out from them. JavaScript, not constant-time (README.md's Design notes on T26 say what grade `crypto` is). The
// search is a generator that yields between its steps, so the one body serves both the synchronous call, which runs it
// to the end, and the callback form, which gives the page back to its event loop every few milliseconds. The callback
// form asks the platform's Web Crypto for the two primes first, where it takes the key's size and exponent, and
// falls back to the search where it does not.
//
// A key made here has what OpenSSL gives one: a modulus of exactly the asked number of bits, `p` above `q`, the top two
// bits of each prime set, a public exponent coprime to both `p - 1` and `q - 1`, and a private exponent modulo
// `lcm(p - 1, q - 1)` from 2048 bits and modulo `(p - 1)(q - 1)` below.

import { bytesToBigInt, fromBase64Url } from './crypto-asn1.js'
import type { RsaKey } from './crypto-key-encoding.js'

/** Everything of an RSA key that generation makes. */
export type RsaMaterial = Pick<RsaKey, 'n' | 'e'> & { secret: NonNullable<RsaKey['secret']> }

const bitLength = (value: bigint): number => value.toString(2).length

/** `count` random bits as a `bigint`: the platform's random source, which gives 65536 bytes a call at most. */
function randomBits (count: number): bigint {
  const bytes = new Uint8Array(Math.ceil(count / 8))
  for (let at = 0; at < bytes.length; at += 65_536) globalThis.crypto.getRandomValues(bytes.subarray(at, at + 65_536))
  let value = 0n
  for (const byte of bytes) value = (value << 8n) | BigInt(byte)
  return value & ((1n << BigInt(count)) - 1n)
}

/** `base ** exponent % modulus`, left to right. */
function modularPower (base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n
  const reduced = base % modulus
  for (const bit of exponent.toString(2)) {
    result = (result * result) % modulus
    if (bit === '1') result = (result * reduced) % modulus
  }
  return result
}

function greatestCommonDivisor (a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}

/** The inverse of `value` modulo `modulus`, which they must have no common factor to have. */
function modularInverse (value: bigint, modulus: bigint): bigint {
  let [previous, current, previousFactor, currentFactor] = [modulus, value % modulus, 0n, 1n]
  while (current !== 0n) {
    const quotient = previous / current;
    [previous, current] = [current, previous - quotient * current];
    [previousFactor, currentFactor] = [currentFactor, previousFactor - quotient * currentFactor]
  }
  return ((previousFactor % modulus) + modulus) % modulus
}

/** The primes below 2^15, which the sieve crosses off before any Miller-Rabin round is spent. */
const SMALL_PRIMES: readonly number[] = (() => {
  const composite = new Uint8Array(32_768)
  const primes: number[] = []
  for (let n = 2; n < composite.length; n++) {
    if (composite[n] === 1) continue
    primes.push(n)
    for (let multiple = n * n; multiple < composite.length; multiple += n) composite[multiple] = 1
  }
  return primes
})()

/** Rounds of Miller-Rabin for a random prime of `bits` bits, at least the number that keeps the chance of a composite below 2^-100 (FIPS 186-5, Table B.1). */
const roundsFor = (bits: number): number => bits >= 1536 ? 3 : bits >= 1024 ? 4 : bits >= 512 ? 7 : 12

/** One Miller-Rabin round of `n` (odd, above 3) for the witness `a`. */
function passesRound (n: bigint, a: bigint, oddPart: bigint, twos: number): boolean {
  const last = n - 1n
  let x = modularPower(a, oddPart, n)
  if (x === 1n || x === last) return true
  for (let step = 1; step < twos; step++) {
    x = (x * x) % n
    if (x === last) return true
  }
  return false
}

/** A random prime of `bits` bits with its top two bits set, and `e` coprime to the prime less one. Yields between steps. */
function * searchPrime (bits: number, e: bigint): Generator<void, bigint> {
  const rounds = roundsFor(bits)
  const reach = 1 << 18
  for (;;) {
    const start = randomBits(bits) | (3n << BigInt(bits - 2)) | 1n
    const remainders = SMALL_PRIMES.map((prime) => Number(start % BigInt(prime)))
    yield
    for (let delta = 0; delta < reach; delta += 2) {
      let divisible = false
      for (let at = 0; at < SMALL_PRIMES.length; at++) {
        if ((remainders[at]! + delta) % SMALL_PRIMES[at]! === 0) { divisible = true; break }
      }
      if (divisible) continue
      const candidate = start + BigInt(delta)
      if (candidate >> BigInt(bits) !== 0n) break
      if (greatestCommonDivisor(candidate - 1n, e) !== 1n) continue
      let rest = candidate - 1n
      let twos = 0
      while ((rest & 1n) === 0n) { rest >>= 1n; twos++ }
      if (!passesRound(candidate, 2n, rest, twos)) { yield; continue }
      let prime = true
      for (let round = 1; round < rounds && prime; round++) {
        yield
        const witness = 2n + (randomBits(bits + 64) % (candidate - 3n))
        prime = passesRound(candidate, witness, rest, twos)
      }
      if (prime) return candidate
    }
  }
}

/** The key from its primes: the modulus, and the exponents of the private key. `p` is the larger prime. */
export function rsaFromPrimes (first: bigint, second: bigint, e: bigint, modulusBits: number): RsaMaterial {
  const [p, q] = first > second ? [first, second] : [second, first]
  const phi = (p - 1n) * (q - 1n)
  const d = modularInverse(e, modulusBits >= 2048 ? phi / greatestCommonDivisor(p - 1n, q - 1n) : phi)
  return { n: p * q, e, secret: { d, p, q, dp: d % (p - 1n), dq: d % (q - 1n), qi: modularInverse(q, p) } }
}

/** Primes of the two sizes a modulus of `bits` bits is made of: the larger gets the odd bit. */
function * searchKey (bits: number, e: bigint): Generator<void, RsaMaterial> {
  const half = bits >> 1
  for (;;) {
    const p = yield * searchPrime(bits - half, e)
    const q = yield * searchPrime(half, e)
    const apart = p > q ? p - q : q - p
    // The primes must differ in more than their low bits, which a random pair does with all but a vanishing chance.
    if (apart <= (1n << BigInt(Math.max(0, half - 100)))) continue
    const key = rsaFromPrimes(p, q, e, bits)
    if (bitLength(key.n) === bits) return key
  }
}

/** A key of `bits` bits (512 or more) and public exponent `e` (odd, 3 or more), searched for to the end before the call returns. */
export function generateRsaSync (bits: number, e: number): RsaMaterial {
  const search = searchKey(bits, BigInt(e))
  for (let step = search.next(); ; step = search.next()) if (step.done === true) return step.value
}

const nextTask = async (): Promise<void> => { await new Promise<void>((resolve) => setTimeout(resolve, 0)) }

/** The platform's own generator, for the sizes and exponents it takes. Its two primes are all that is kept. */
async function platformPrimes (bits: number, e: number): Promise<{ p: bigint, q: bigint } | undefined> {
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle as SubtleCrypto | undefined
  if (subtle === undefined || (e !== 65_537 && e !== 3)) return undefined
  try {
    const exponent = e === 3 ? Uint8Array.of(3) : Uint8Array.of(1, 0, 1)
    const pair = await subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: bits, publicExponent: exponent, hash: 'SHA-256' }, true, ['sign', 'verify']) as CryptoKeyPair
    const jwk = await subtle.exportKey('jwk', pair.privateKey)
    return { p: bytesToBigInt(fromBase64Url(jwk.p ?? '')), q: bytesToBigInt(fromBase64Url(jwk.q ?? '')) }
  } catch {
    return undefined
  }
}

/** The same key as `generateRsaSync` over the platform's generator where it takes the size, else over the search with the event loop given back every 10 ms. */
export async function generateRsaAsync (bits: number, e: number): Promise<RsaMaterial> {
  const platform = await platformPrimes(bits, e)
  if (platform !== undefined) {
    const key = rsaFromPrimes(platform.p, platform.q, BigInt(e), bits)
    if (bitLength(key.n) === bits) return key
  }
  const search = searchKey(bits, BigInt(e))
  let sliceStart = performance.now()
  for (let step = search.next(); ; step = search.next()) {
    if (step.done === true) return step.value
    if (performance.now() - sliceStart > 10) {
      await nextTask()
      sliceStart = performance.now()
    }
  }
}
