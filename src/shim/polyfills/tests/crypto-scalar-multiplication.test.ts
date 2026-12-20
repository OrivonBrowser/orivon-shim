// A scalar multiplication by a secret (a signature's nonce, a private key) runs the same number of group operations
// whatever the scalar, so that signing time does not grow with the bit length of the nonce (the Minerva and LadderLeak
// attacks recover a key from that). Counted here through the operations themselves; the answers are held to Node's.

import * as nodeCrypto from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BX25519, BY25519, CURVES, type Curve, EDWARDS, type Edwards, L25519, P25519, ed25519PublicKey, edwardsMultiply, invert, multiply, publicPoint, scalarMultiply } from '../crypto-curves.js'
import { signEd25519 } from '../crypto-eddsa.js'

const hex = (value: Uint8Array): string => Buffer.from(value).toString('hex')
const toBytes = (value: bigint, size: number): Buffer => Buffer.from(value.toString(16).padStart(size * 2, '0'), 'hex')
const bitLength = (value: bigint): number => value.toString(2).length

/** Scalars that stress a multiplication: the shortest, the longest, both ends of the order, and a fixed spread between. */
function scalarsBelow (order: bigint): bigint[] {
  const spread = [1n, 2n, 3n, 255n, 256n, (order >> 1n) - 1n, order >> 1n, (order >> 1n) + 1n, order - 3n, order - 2n, order - 1n]
  let state = 0x9e3779b97f4a7c15n
  for (let i = 0; i < 6; i++) {
    state = (state * 6364136223846793005n + 1442695040888963407n) % (1n << 64n)
    spread.push(((state << 192n) | (state << 128n) | (state << 64n) | state) % (order - 1n) + 1n)
  }
  return spread
}

describe('scalarMultiply', () => {
  // The group of integers modulo a prime `order` under addition: `point` times `scalar` is `scalar` modulo `order`.
  const counted = (order: bigint): { group: { add: (a: bigint, b: bigint) => bigint, double: (a: bigint) => bigint }, adds: () => number, doubles: () => number } => {
    let adds = 0
    let doubles = 0
    return {
      group: { add: (a, b) => { adds++; return (a + b) % order }, double: (a) => { doubles++; return (2n * a) % order } },
      adds: () => adds,
      doubles: () => doubles
    }
  }

  it.each([...CURVES.map((curve) => [curve.name, curve.n] as const), ['ed25519', L25519] as const])('%s: the same operations for every scalar, and the product is right', (_name, order) => {
    const bits = bitLength(order)
    const scalars = [0n, ...scalarsBelow(order), order, order + 1n, order * 5n + 7n]
    for (const scalar of scalars) {
      const { group, adds, doubles } = counted(order)
      expect(scalarMultiply(group, order, scalar, 1n)).toBe(scalar % order)
      expect([adds(), doubles()], `scalar ${scalar}`).toEqual([bits, bits + 1])
    }
  })
})

describe.each(CURVES.map((curve) => [curve.name, curve] as const))('%s', (_name, curve) => {
  /** The curve with each read of a member counted: each doubling reads `a` and `p` once, each addition `p` once (whatever the points are), and the affine result `p` four times more. */
  function counting (): { curve: Curve, reads: Record<string, number> } {
    const reads: Record<string, number> = { a: 0, p: 0 }
    const proxy = new Proxy(curve, { get (target, key) { if (typeof key === 'string' && key in reads) reads[key]!++; return target[key as keyof Curve] } })
    return { curve: proxy, reads }
  }

  it('multiplies a point with the same number of steps for the scalar 1 as for n - 1', () => {
    const operations = [1n, 2n, curve.n >> 1n, curve.n - 2n, curve.n - 1n].map((scalar) => {
      const { curve: probe, reads } = counting()
      multiply(probe, scalar, curve.gx, curve.gy)
      return reads
    })
    for (const reads of operations) expect(reads).toEqual(operations[0])
    // The ladder doubles once to start and then doubles and adds once on each of the bits of the order.
    const bits = bitLength(curve.n)
    expect(operations[0]).toEqual({ a: bits + 1, p: (bits + 1) + bits + 4 })
  })

  it('gives the public point Node gives for each private scalar, and refuses 0 and n', () => {
    for (const scalar of scalarsBelow(curve.n)) {
      const d = toBytes(scalar, curve.size)
      const ecdh = nodeCrypto.createECDH(curve.name)
      ecdh.setPrivateKey(d)
      expect(hex(publicPoint(curve, d)), `scalar ${scalar}`).toBe(ecdh.getPublicKey('hex'))
    }
    expect(() => publicPoint(curve, toBytes(0n, curve.size))).toThrow(RangeError)
    expect(() => publicPoint(curve, toBytes(curve.n, curve.size))).toThrow(RangeError)
  })

  it('multiplies a point other than the base point as Node does (the shared secret of an ECDH)', () => {
    const peer = nodeCrypto.createECDH(curve.name)
    peer.generateKeys()
    const point = peer.getPublicKey()
    const x = BigInt(`0x${point.subarray(1, 1 + curve.size).toString('hex')}`)
    const y = BigInt(`0x${point.subarray(1 + curve.size).toString('hex')}`)
    for (const scalar of scalarsBelow(curve.n)) {
      const mine = nodeCrypto.createECDH(curve.name)
      mine.setPrivateKey(toBytes(scalar, curve.size))
      const shared = multiply(curve, scalar, x, y)!
      expect(hex(toBytes(shared.x, curve.size)), `scalar ${scalar}`).toBe(mine.computeSecret(point).toString('hex'))
    }
  })
})

describe('Ed25519', () => {
  afterEach(() => vi.restoreAllMocks())

  const base: Edwards = [BX25519, BY25519, 1n, (BX25519 * BY25519) % P25519]
  const affine = (point: Edwards): [bigint, bigint] => {
    const zInverse = invert(point[2], P25519)
    return [(point[0] * zInverse) % P25519, (point[1] * zInverse) % P25519]
  }

  /** The additions and doublings `run` makes. */
  function operationsOf (run: () => void): [number, number] {
    const adds = vi.spyOn(EDWARDS, 'add')
    const doubles = vi.spyOn(EDWARDS, 'double')
    run()
    const counts: [number, number] = [adds.mock.calls.length, doubles.mock.calls.length]
    vi.restoreAllMocks()
    return counts
  }

  it('multiplies with the same number of steps for the scalar 1 as for L - 1', () => {
    const counts = [1n, 2n, L25519 >> 1n, L25519 - 2n, L25519 - 1n].map((scalar) => operationsOf(() => edwardsMultiply(scalar, base)))
    for (const count of counts) expect(count).toEqual([bitLength(L25519), bitLength(L25519) + 1])
  })

  it('has the same number of steps for the public key of any seed and for the signature of any message', () => {
    const seeds = [Buffer.alloc(32, 0), Buffer.alloc(32, 0xff), Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex'), nodeCrypto.randomBytes(32)]
    const expected = [bitLength(L25519), bitLength(L25519) + 1]
    for (const seed of seeds) expect(operationsOf(() => ed25519PublicKey(seed))).toEqual(expected)
    const publicKey = ed25519PublicKey(seeds[2]!)
    for (const message of [Buffer.alloc(0), Buffer.from('a'), Buffer.alloc(1000, 7), nodeCrypto.randomBytes(100)]) {
      expect(operationsOf(() => signEd25519(seeds[2]!, publicKey, message))).toEqual(expected)
    }
  })

  it('gives the public key Node gives for each seed', () => {
    for (let round = 0; round < 6; round++) {
      const { privateKey } = nodeCrypto.generateKeyPairSync('ed25519')
      const { d, x } = privateKey.export({ format: 'jwk' }) as { d: string, x: string }
      expect(hex(ed25519PublicKey(Buffer.from(d, 'base64url')))).toBe(Buffer.from(x, 'base64url').toString('hex'))
    }
  })

  it('multiplies the base point by 0, 1, 2 and the group order as the group does', () => {
    const [x1, y1] = affine(edwardsMultiply(1n, base))
    expect([x1, y1]).toEqual([BX25519, BY25519])
    expect(affine(edwardsMultiply(2n, base))).toEqual(affine(EDWARDS.double(base)))
    expect(affine(edwardsMultiply(0n, base))).toEqual([0n, 1n])
    expect(affine(edwardsMultiply(L25519, base))).toEqual([0n, 1n])
    expect(affine(edwardsMultiply(L25519 + 5n, base))).toEqual(affine(edwardsMultiply(5n, base)))
  })
})
