// The curve arithmetic a key needs to be made from its private half or checked: the public point of an EC private key
// (P-256, P-384, P-521, secp256k1) and whether a point lies on its curve, the Ed25519 public key of a seed and the
// X25519 public key of a private key. `bigint`, one scalar multiplication per key, no table. A scalar multiplication runs
// the same number of group operations whatever the scalar (`scalarMultiply`), so the time of a signature does not grow
// with the bit length of its nonce; `bigint` arithmetic itself is still not constant-time (README.md's Design notes on
// T26 say what grade `crypto` is).

import cryptoBrowserify from 'crypto-browserify'
import { bigIntToBytes, bytesToBigInt, concatBytes } from './crypto-asn1.js'

const hex = (text: string): bigint => BigInt(`0x${text}`)

/** A short Weierstrass curve `y^2 = x^3 + ax + b` over the prime field `p`, of prime order `n`. */
export interface Curve {
  /** OpenSSL's name, which `asymmetricKeyDetails.namedCurve` and `getCurves()` use. */
  readonly name: string
  /** The `crv` of a JWK. */
  readonly jwk: string
  readonly oid: string
  readonly p: bigint
  readonly a: bigint
  readonly b: bigint
  readonly n: bigint
  readonly gx: bigint
  readonly gy: bigint
  /** Bytes of one coordinate or of the private scalar. */
  readonly size: number
}

export const CURVES: readonly Curve[] = [
  {
    name: 'prime256v1', jwk: 'P-256', oid: '1.2.840.10045.3.1.7', size: 32,
    p: hex('ffffffff00000001000000000000000000000000ffffffffffffffffffffffff'),
    a: hex('ffffffff00000001000000000000000000000000fffffffffffffffffffffffc'),
    b: hex('5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b'),
    n: hex('ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'),
    gx: hex('6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'),
    gy: hex('4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')
  },
  {
    name: 'secp384r1', jwk: 'P-384', oid: '1.3.132.0.34', size: 48,
    p: hex('fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000ffffffff'),
    a: hex('fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000fffffffc'),
    b: hex('b3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aef'),
    n: hex('ffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973'),
    gx: hex('aa87ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55296c3a545e3872760ab7'),
    gy: hex('3617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5f')
  },
  {
    name: 'secp521r1', jwk: 'P-521', oid: '1.3.132.0.35', size: 66,
    p: hex('1ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'),
    a: hex('1fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc'),
    b: hex('51953eb9618e1c9a1f929a21a0b68540eea2da725b99b315f3b8b489918ef109e156193951ec7e937b1652c0bd3bb1bf073573df883d2c34f1ef451fd46b503f00'),
    n: hex('1fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409'),
    gx: hex('c6858e06b70404e9cd9e3ecb662395b4429c648139053fb521f828af606b4d3dbaa14b5e77efe75928fe1dc127a2ffa8de3348b3c1856a429bf97e7e31c2e5bd66'),
    gy: hex('11839296a789a3bc0045c8a5fb42c7d1bd998f54449579b446817afbd17273e662c97ee72995ef42640c550b9013fad0761353c7086a272c24088be94769fd16650')
  },
  {
    name: 'secp256k1', jwk: 'secp256k1', oid: '1.3.132.0.10', size: 32,
    p: hex('fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f'),
    a: 0n,
    b: 7n,
    n: hex('fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'),
    gx: hex('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'),
    gy: hex('483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8')
  }
]

export const curveByOid = (oid: string): Curve | undefined => CURVES.find((curve) => curve.oid === oid)
export const curveByJwk = (name: unknown): Curve | undefined => CURVES.find((curve) => curve.jwk === name)

export const mod = (value: bigint, modulus: bigint): bigint => { const rest = value % modulus; return rest >= 0n ? rest : rest + modulus }

export function power (base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n
  for (let b = mod(base, modulus), e = exponent; e > 0n; e >>= 1n) {
    if ((e & 1n) === 1n) result = (result * b) % modulus
    b = (b * b) % modulus
  }
  return result
}

export const invert = (value: bigint, modulus: bigint): bigint => power(value, modulus - 2n, modulus)

/** A point in Jacobian coordinates, `null` for the point at infinity. */
export type Jacobian = [bigint, bigint, bigint] | null

function double (curve: Curve, point: Jacobian): Jacobian {
  const { p, a } = curve
  if (point === null) return null
  const [x, y, z] = point
  if (y === 0n) return null
  const ySquared = (y * y) % p
  const s = (4n * x * ySquared) % p
  const m = (3n * x * x + a * power(z, 4n, p)) % p
  const x3 = mod(m * m - 2n * s, p)
  return [x3, mod(m * (s - x3) - 8n * ySquared * ySquared, p), (2n * y * z) % p]
}

export function add (curve: Curve, left: Jacobian, right: Jacobian): Jacobian {
  const { p } = curve
  if (left === null) return right
  if (right === null) return left
  const [x1, y1, z1] = left
  const [x2, y2, z2] = right
  const z1Squared = (z1 * z1) % p
  const z2Squared = (z2 * z2) % p
  const u1 = (x1 * z2Squared) % p
  const u2 = (x2 * z1Squared) % p
  const s1 = (y1 * z2Squared * z2) % p
  const s2 = (y2 * z1Squared * z1) % p
  if (u1 === u2) return s1 === s2 ? double(curve, left) : null
  const h = mod(u2 - u1, p)
  const r = mod(s2 - s1, p)
  const hSquared = (h * h) % p
  const hCubed = (hSquared * h) % p
  const x3 = mod(r * r - hCubed - 2n * u1 * hSquared, p)
  return [x3, mod(r * (u1 * hSquared - x3) - s1 * hCubed, p), (h * z1 * z2) % p]
}

/** The two operations of a group a point of which `scalarMultiply` multiplies. */
export interface Group<Point> {
  add: (left: Point, right: Point) => Point
  double: (point: Point) => Point
}

/**
 * `scalar` times `point`, a point of prime order `order`, by a Montgomery ladder of a fixed length: `scalar` is taken
 * modulo `order` and lifted to `scalar + order` or `scalar + 2 * order`, whichever has exactly one more bit than `order`,
 * so every call runs one addition and one doubling on each of the same number of steps, whatever the scalar, and none
 * starts on the cheap point at infinity a short scalar would walk through. The ladder keeps two points `point` apart, and
 * a bit only decides which of the two the doubling is taken from, by an index and not a branch.
 */
export function scalarMultiply<Point> (group: Group<Point>, order: bigint, scalar: bigint, point: Point): Point {
  const bits = order.toString(2).length
  const sum = mod(scalar, order) + order
  // Bit `bits` of the sum is set unless it is below 2^bits, and then one more `order` carries it there.
  const lifted = sum + order * (1n - ((sum >> BigInt(bits)) & 1n))
  let pair: [Point, Point] = [point, group.double(point)]
  for (let at = bits - 1; at >= 0; at--) {
    const bit = Number((lifted >> BigInt(at)) & 1n)
    const next: [Point, Point] = [pair[0], pair[1]]
    next[bit] = group.double(pair[bit]!)
    next[1 - bit] = group.add(pair[0], pair[1])
    pair = next
  }
  return pair[0]
}

/** `scalar` times the point `(x, y)` of `curve`, as affine coordinates; `undefined` for the point at infinity. */
export function multiply (curve: Curve, scalar: bigint, x: bigint, y: bigint): { x: bigint, y: bigint } | undefined {
  const result = scalarMultiply<Jacobian>({ add: (left, right) => add(curve, left, right), double: (point) => double(curve, point) }, curve.n, scalar, [x, y, 1n])
  if (result === null) return undefined
  const zInverse = invert(result[2], curve.p)
  const zSquared = (zInverse * zInverse) % curve.p
  return { x: (result[0] * zSquared) % curve.p, y: (result[1] * zSquared * zInverse) % curve.p }
}

/** The public point of the private scalar `d` (1 to n - 1), uncompressed: `04 || x || y`. */
export function publicPoint (curve: Curve, d: Uint8Array): Uint8Array {
  const point = multiply(curve, bytesToBigInt(d), curve.gx, curve.gy)
  if (point === undefined) throw new RangeError('private scalar out of range')
  return encodePoint(curve, point.x, point.y, 'uncompressed')
}

export const isValidScalar = (curve: Curve, d: Uint8Array): boolean => {
  const value = bytesToBigInt(d)
  return value > 0n && value < curve.n
}

/** The encodings SEC1 gives a point: 04 and 06/07 carry both coordinates, 02/03 only x. */
export type PointForm = 'uncompressed' | 'compressed' | 'hybrid'

export function encodePoint (curve: Curve, x: bigint, y: bigint, form: PointForm): Uint8Array {
  const xBytes = bigIntToBytes(x, curve.size)
  const yBytes = bigIntToBytes(y, curve.size)
  const odd = (y & 1n) === 1n
  if (form === 'compressed') return concatBytes(Uint8Array.of(odd ? 3 : 2), xBytes)
  return concatBytes(Uint8Array.of(form === 'hybrid' ? (odd ? 7 : 6) : 4), xBytes, yBytes)
}

/** The coordinates and the form of an encoded point on `curve`, or `undefined` for bytes that are no point of it. */
export function decodePoint (curve: Curve, bytes: Uint8Array): { x: bigint, y: bigint, form: PointForm } | undefined {
  const { p, size } = curve
  const kind = bytes[0]
  const onCurve = (x: bigint, y: bigint): boolean => x < p && y < p && mod(y * y - (x * x * x + curve.a * x + curve.b), p) === 0n
  if ((kind === 4 || kind === 6 || kind === 7) && bytes.length === 1 + 2 * size) {
    const x = bytesToBigInt(bytes.subarray(1, 1 + size))
    const y = bytesToBigInt(bytes.subarray(1 + size))
    if (!onCurve(x, y)) return undefined
    if (kind !== 4 && ((y & 1n) === 1n) !== (kind === 7)) return undefined
    return { x, y, form: kind === 4 ? 'uncompressed' : 'hybrid' }
  }
  if ((kind === 2 || kind === 3) && bytes.length === 1 + size) {
    const x = bytesToBigInt(bytes.subarray(1))
    if (x >= p) return undefined
    // Every curve here has p = 3 (mod 4), so a square root is one power.
    let y = power(mod(x * x * x + curve.a * x + curve.b, p), (p + 1n) / 4n, p)
    if (mod(y * y, p) !== mod(x * x * x + curve.a * x + curve.b, p)) return undefined
    if (((y & 1n) === 1n) !== (kind === 3)) y = p - y
    return { x, y, form: 'compressed' }
  }
  return undefined
}

// Curve25519 (RFC 7748, RFC 8032).
export const P25519 = (1n << 255n) - 19n

/** The X25519 function of RFC 7748 on a 32-byte scalar and u-coordinate. */
export function x25519 (scalar: Uint8Array, u: Uint8Array): Uint8Array {
  const k = Uint8Array.from(scalar)
  k[0] = k[0]! & 248
  k[31] = (k[31]! & 127) | 64
  const kInt = bytesToBigInt(k.toReversed())
  const x1 = bytesToBigInt(Uint8Array.from(u).toReversed()) & ((1n << 255n) - 1n)
  const p = P25519
  let x2 = 1n
  let z2 = 0n
  let x3 = x1
  let z3 = 1n
  let swap = 0n
  for (let t = 254n; t >= 0n; t--) {
    const bit = (kInt >> t) & 1n
    swap ^= bit
    if (swap === 1n) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2] }
    swap = bit
    const a = (x2 + z2) % p
    const aa = (a * a) % p
    const b = mod(x2 - z2, p)
    const bb = (b * b) % p
    const e = mod(aa - bb, p)
    const c = (x3 + z3) % p
    const d = mod(x3 - z3, p)
    const da = (d * a) % p
    const cb = (c * b) % p
    const sum = (da + cb) % p
    const diff = mod(da - cb, p)
    x3 = (sum * sum) % p
    z3 = (x1 * ((diff * diff) % p)) % p
    x2 = (aa * bb) % p
    z2 = (e * (aa + 121665n * e)) % p
  }
  if (swap === 1n) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2] }
  return bigIntToBytes((x2 * invert(z2, p)) % p, 32).toReversed()
}

/** The X25519 public key of a private key: the function applied to the base point u = 9. */
export const x25519PublicKey = (privateKey: Uint8Array): Uint8Array => x25519(privateKey, Uint8Array.of(9, ...new Array<number>(31).fill(0)))

export const D25519 = mod(-121665n * invert(121666n, P25519), P25519)
export const BX25519 = 15112221349535400772501151409588531511454012693041857206046113283949847762202n
export const BY25519 = 46316835694926478169428394003475163141307993866256225615783033603165251855960n

/** A point of the Ed25519 curve in extended coordinates (X, Y, Z, T). */
export type Edwards = [bigint, bigint, bigint, bigint]

export function edwardsAdd (left: Edwards, right: Edwards): Edwards {
  const p = P25519
  const [x1, y1, z1, t1] = left
  const [x2, y2, z2, t2] = right
  const a = mod((y1 - x1) * (y2 - x2), p)
  const b = ((y1 + x1) * (y2 + x2)) % p
  const c = (((t1 * 2n * D25519) % p) * t2) % p
  const d = (((z1 * 2n) % p) * z2) % p
  const e = mod(b - a, p)
  const f = mod(d - c, p)
  const g = (d + c) % p
  const h = (b + a) % p
  return [(e * f) % p, (g * h) % p, (f * g) % p, (e * h) % p]
}

/** Edwards points added by the unified formula, which also doubles. */
export const EDWARDS: Group<Edwards> = { add: edwardsAdd, double: (point) => edwardsAdd(point, point) }

/** The order of the Ed25519 base point. */
export const L25519 = (1n << 252n) + 27742317777372353535851937790883648493n

/** `scalar` times `point`, a point of order `L25519` (the base point): the ladder of `scalarMultiply`. */
export const edwardsMultiply = (scalar: bigint, point: Edwards): Edwards => scalarMultiply(EDWARDS, L25519, scalar, point)

/** The Ed25519 public key of a 32-byte seed: the base point times the clamped lower half of SHA-512(seed). */
export function ed25519PublicKey (seed: Uint8Array): Uint8Array {
  const digest = new Uint8Array(cryptoBrowserify.createHash('sha512').update(seed).digest())
  const lower = digest.slice(0, 32)
  lower[0] = lower[0]! & 248
  lower[31] = (lower[31]! & 127) | 64
  const scalar = bytesToBigInt(lower.toReversed())
  const result = edwardsMultiply(scalar, [BX25519, BY25519, 1n, (BX25519 * BY25519) % P25519])
  const zInverse = invert(result[2], P25519)
  const x = (result[0] * zInverse) % P25519
  const y = (result[1] * zInverse) % P25519
  const encoded = bigIntToBytes(y, 32).toReversed()
  encoded[31] = encoded[31]! | (Number(x & 1n) << 7)
  return encoded
}

