// `crypto.checkPrime`, `checkPrimeSync`, `generatePrime` and `generatePrimeSync` (polyfills/crypto-prime.ts): the
// shim's answers held to Node's. `node:crypto` is the oracle where the answer is fixed (a number is prime or it is
// not; an argument is refused with Node's code and words) and the judge where it is random (a prime the shim drew
// must pass Node's own check, with every option the call carried).

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import shim, { checkPrime, checkPrimeSync, generatePrime, generatePrimeSync } from '../crypto.js'
import { bitLength, randomBits } from '../crypto-prime-math.js'
import { capturing, expectUncaught } from '../../tests/support/uncaught-capture.js'

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

type Outcome = { readonly value: unknown } | { readonly name: string, readonly code: string | undefined, readonly message: string }

/** What a call answers, or the name, code and message of what it throws. */
function outcome (run: () => unknown): Outcome {
  try {
    return { value: run() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { name, code, message }
  }
}

/** The value of an ArrayBuffer as one unsigned big-endian integer. */
function integerOf (buffer: ArrayBuffer): bigint {
  const hex = Buffer.from(buffer).toString('hex')
  return hex === '' ? 0n : BigInt(`0x${hex}`)
}

const bitsOf = (value: bigint): number => value.toString(2).length

/** Both Node and the shim called with `args`: the same answer, or the same error. */
function expectSameOutcome (name: 'checkPrimeSync' | 'generatePrimeSync', ...args: unknown[]): void {
  const node = nodeCrypto[name] as (...rest: unknown[]) => unknown
  const page = shim[name] as (...rest: unknown[]) => unknown
  const expected = outcome(() => node(...args))
  const actual = outcome(() => page(...args))
  expect(actual, `${name}(${args.map(String).join(', ')})`).toEqual(expected)
}

/** The Carmichael numbers below 600000, Chernick's and the composites that fool a fixed base. */
const COMPOSITES: readonly bigint[] = [
  561n, 1105n, 1729n, 2465n, 2821n, 6601n, 8911n, 10585n, 15841n, 29341n, 41041n, 46657n, 52633n, 62745n, 63973n, 75361n,
  101101n, 115921n, 126217n, 162401n, 172081n, 188461n, 252601n, 278545n, 294409n, 314821n, 334153n, 340561n, 399001n, 410041n,
  449065n, 488881n, 512461n,
  // Strong pseudoprimes to base 2, and to the bases of 2 to 7.
  2047n, 3277n, 4033n, 4681n, 8321n, 42799n, 3215031751n,
  // Strong pseudoprimes to the first 9, 12 and 13 primes as bases.
  3825123056546413051n, 318665857834031151167461n, 3317044064679887385961981n,
  // A square and the product of two Mersenne primes.
  (2n ** 61n - 1n) ** 2n, (2n ** 61n - 1n) * (2n ** 89n - 1n), 2n ** 127n + 1n, 2n ** 67n - 1n, 2n ** 257n - 1n
]

const PRIMES: readonly bigint[] = [
  2n, 3n, 5n, 7n, 1999n, 2003n, 2n ** 31n - 1n, 2n ** 61n - 1n, 2n ** 89n - 1n, 2n ** 107n - 1n, 2n ** 127n - 1n,
  2n ** 521n - 1n, 2n ** 607n - 1n, 18446744073709551557n, 340282366920938463463374607431768211297n
]

/** A Carmichael number of Chernick's form (6k + 1)(12k + 1)(18k + 1), from the first k above `start` that makes all three prime. */
function chernick (start: bigint): bigint {
  for (let k = start; ; k++) {
    if (nodeCrypto.checkPrimeSync(6n * k + 1n) && nodeCrypto.checkPrimeSync(12n * k + 1n) && nodeCrypto.checkPrimeSync(18n * k + 1n)) {
      return (6n * k + 1n) * (12n * k + 1n) * (18n * k + 1n)
    }
  }
}

describe('checkPrimeSync', () => {
  it('is a function of the module under its own name, as Node has it', () => {
    expect(shim.checkPrimeSync).toBe(checkPrimeSync)
    expect(shim.checkPrime).toBe(checkPrime)
    expect(shim.generatePrimeSync).toBe(generatePrimeSync)
    expect(shim.generatePrime).toBe(generatePrime)
    for (const name of ['checkPrime', 'checkPrimeSync', 'generatePrime', 'generatePrimeSync'] as const) {
      expect(shim[name].length, `${name}.length`).toBe(nodeCrypto[name].length)
      expect(shim[name].name, `${name}.name`).toBe(nodeCrypto[name].name)
    }
  })

  it('answers every integer below 6000 as Node does', () => {
    for (let candidate = 0n; candidate < 6000n; candidate++) {
      if (checkPrimeSync(candidate) !== nodeCrypto.checkPrimeSync(candidate)) throw new Error(`disagrees on ${String(candidate)}`)
    }
  })

  it('runs no fewer rounds than OpenSSL does, however few `checks` names', () => {
    const random = vi.spyOn(globalThis.crypto, 'getRandomValues')
    const draws = (options: object): number => { random.mockClear(); checkPrimeSync(2n ** 127n - 1n, options); return random.mock.calls.length }
    const usual = draws({})
    expect(draws({ checks: 1 })).toBeGreaterThanOrEqual(usual / 2)
    expect(draws({ checks: 1 })).toBeGreaterThan(30)
    expect(draws({ checks: 200 })).toBeGreaterThan(usual)
    random.mockRestore()
  })

  it('finds the primes prime and the Carmichael numbers and strong pseudoprimes composite', () => {
    for (const prime of PRIMES) expect(checkPrimeSync(prime), String(prime)).toBe(true)
    for (const composite of COMPOSITES) expect(checkPrimeSync(composite), String(composite)).toBe(false)
  })

  it('refuses a Carmichael number whose three primes are about 100 bits, where no fixed base list settles it', () => {
    const number = chernick(2n ** 98n)
    expect(nodeCrypto.checkPrimeSync(number)).toBe(false)
    expect(checkPrimeSync(number)).toBe(false)
    // Such a number is a strong liar for a large share of the bases, so a few rounds are asked of it, not one.
    expect(checkPrimeSync(number, { checks: 24 })).toBe(false)
  })

  it('agrees with Node on random numbers of 64 and 160 bits, and accepts the primes Node draws', () => {
    for (let round = 0; round < 40; round++) {
      const small = BigInt(`0x${nodeCrypto.randomBytes(8).toString('hex')}`) | 1n
      expect(checkPrimeSync(small), String(small)).toBe(nodeCrypto.checkPrimeSync(small))
    }
    for (let round = 0; round < 60; round++) {
      const wide = BigInt(`0x${nodeCrypto.randomBytes(20).toString('hex')}`) | 1n
      expect(checkPrimeSync(wide), String(wide)).toBe(nodeCrypto.checkPrimeSync(wide))
    }
    for (const bits of [64, 128, 256, 512, 1024]) {
      const prime = nodeCrypto.generatePrimeSync(bits, { bigint: true })
      expect(checkPrimeSync(prime), `${String(bits)} bits`).toBe(true)
      expect(checkPrimeSync(prime + 2n * BigInt(bits)), `${String(bits)} bits plus ${String(2 * bits)}`).toBe(nodeCrypto.checkPrimeSync(prime + 2n * BigInt(bits)))
    }
  })

  it('reads the candidate as Node does: a bigint, or the bytes of an ArrayBuffer, a TypedArray, a DataView or a Buffer', () => {
    const forms: unknown[] = [
      7n, Buffer.from([7]), Buffer.from([0, 0, 7]), Buffer.alloc(0), Buffer.alloc(3), new ArrayBuffer(0), new Uint8Array([7]).buffer,
      new Uint8Array([1, 1]), new Uint16Array([7]), new Uint16Array([0x0101]), new Uint32Array([257]), new DataView(new Uint8Array([7]).buffer),
      new Uint8Array([9, 7, 9]).subarray(1, 2), new DataView(new Uint8Array([9, 7, 9]).buffer, 1, 1), new SharedArrayBuffer(1),
      Buffer.from('0100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000', 'hex'),
      Buffer.from('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f', 'hex')
    ]
    for (const form of forms) expectSameOutcome('checkPrimeSync', form)
    expect(checkPrimeSync(Buffer.from([7]))).toBe(true)
    expect(checkPrimeSync(new Uint16Array([7]))).toBe(false)
    expect(checkPrimeSync(new Uint8Array([9, 7, 9]).subarray(1, 2))).toBe(true)
  })

  it('refuses a bad candidate, options or checks with Node\'s code and words', () => {
    const candidates = [undefined, null, 7, '7', true, Symbol('x'), {}, [7], Object(7n), () => 1, -7n, -(2n ** 40n), 2n ** 70n * -1n]
    for (const candidate of candidates) expectSameOutcome('checkPrimeSync', candidate)
    const options = [null, 'x', 5, [], () => undefined, {}, { checks: 0 }, { checks: 1 }, { checks: -1 }, { checks: 1.5 }, { checks: '1' }, { checks: null }, { checks: undefined },
      { checks: NaN }, { checks: Infinity }, { checks: 2 ** 31 }, { checks: 2 ** 32 - 1 }, { checks: -(2 ** 33) }, Object.create({ checks: 'a' })]
    for (const option of options) expectSameOutcome('checkPrimeSync', 7n, option)
    expectSameOutcome('checkPrimeSync', 7n, undefined)
  })

  it('takes `checks` as a number of rounds that never decide the answer for a prime, and may let a composite pass only by chance', () => {
    expect(checkPrimeSync(2n ** 127n - 1n, { checks: 1 })).toBe(true)
    expect(checkPrimeSync(2n ** 127n - 1n, { checks: 2 ** 31 - 1 })).toBe(true)
    expect(checkPrimeSync(561n, { checks: 1 })).toBe(false)
  })
})

describe('checkPrime', () => {
  const call = async (...args: unknown[]): Promise<{ error: unknown, result: unknown, arguments: number }> => await new Promise((resolve) => {
    ;(checkPrime as (...rest: unknown[]) => void)(...args, (...got: unknown[]) => { resolve({ error: got[0], result: got[1], arguments: got.length }) })
  })

  it('calls back with no error and the answer, later, and returns undefined', async () => {
    let early = true
    let returned: unknown = 'unset'
    const answer = new Promise<unknown[]>((resolve) => {
      returned = checkPrime(2n ** 89n - 1n, (...got: unknown[]) => { expect(early).toBe(false); resolve(got) })
    })
    early = false
    expect(returned).toBeUndefined()
    expect(await answer).toEqual([undefined, true])
    expect((await call(561n)).result).toBe(false)
    const withOptions = await call(97n, { checks: 3 })
    expect(withOptions).toEqual({ error: undefined, result: true, arguments: 2 })
  })

  it('refuses what Node refuses, by throwing, before any callback', () => {
    const calls: unknown[][] = [
      [], [7n], [7n, {}], [7n, 5], [7n, {}, 5], [7n, null, () => 1], [7n, 'x', () => 1], [7, 'x', () => 1], [7n, { checks: -1 }, () => 1], [7n, { checks: -1 }],
      [7n, { checks: -1 }, 5], [-1n, () => 1], [7n, () => 1, 5], [7n, undefined, () => 1], [7n, [], () => 1]
    ]
    for (const args of calls) {
      const expected = outcome(() => (nodeCrypto.checkPrime as (...rest: unknown[]) => unknown)(...args))
      const actual = outcome(() => (checkPrime as (...rest: unknown[]) => unknown)(...args))
      expect(actual, `checkPrime(${args.map(String).join(', ')})`).toEqual(expected)
    }
  })

  it('computes in slices: a timer set after the call fires before a long test calls back, and the answer is right', async () => {
    const prime = nodeCrypto.generatePrimeSync(2048, { bigint: true })
    const order: string[] = []
    const finished = new Promise<boolean>((resolve) => {
      checkPrime(prime, { checks: 4 }, (error, result) => { order.push('callback'); resolve(error === undefined && result === true) })
    })
    setTimeout(() => order.push('timer'), 0)
    expect(await finished).toBe(true)
    expect(order).toEqual(['timer', 'callback'])
  })

  it('makes a throw of the callback the process\'s uncaught exception', async () => {
    const capture = await capturing(async () => {
      checkPrime(7n, () => { throw new Error('checkPrime callback threw') })
      await sleep(50)
    })
    expectUncaught(capture, ['checkPrime callback threw'])
  })
})

describe('generatePrimeSync', () => {
  /** A prime of the call, read back: its value, with Node confirming it is prime. */
  function drawn (bits: number, options: Record<string, unknown> = {}): bigint {
    const bigint = generatePrimeSync(bits, { ...options, bigint: true }) as bigint
    expect(nodeCrypto.checkPrimeSync(bigint), `${String(bigint)} is prime`).toBe(true)
    expect(bitsOf(bigint), `${String(bigint)} has ${String(bits)} bits`).toBe(bits)
    return bigint
  }

  it('draws a prime of exactly `bits` bits with the top two bits set, for every size from 2 to 600', () => {
    for (const bits of [2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 16, 17, 24, 31, 32, 33, 53, 63, 64, 65, 80, 100, 127, 128, 129, 160, 255, 256, 257, 300, 512, 600]) {
      for (let round = 0; round < (bits >= 256 ? 2 : 8); round++) {
        const prime = drawn(bits)
        if (bits >= 2) expect(prime >> BigInt(bits - 2), `top bits of ${String(prime)}`).toBe(3n)
      }
    }
  }, 60_000)

  it('answers an ArrayBuffer of ceil(bits / 8) big-endian bytes, or a bigint with `bigint: true`', () => {
    for (const bits of [2, 8, 9, 10, 16, 17, 33, 64, 100, 256]) {
      const buffer = generatePrimeSync(bits) as ArrayBuffer
      expect(Object.prototype.toString.call(buffer)).toBe('[object ArrayBuffer]')
      expect(buffer.byteLength).toBe(Math.ceil(bits / 8))
      expect(bitsOf(integerOf(buffer))).toBe(bits)
      expect(nodeCrypto.checkPrimeSync(buffer)).toBe(true)
      expect(typeof generatePrimeSync(bits, { bigint: true })).toBe('bigint')
      expect(generatePrimeSync(bits, { bigint: false })).toBeInstanceOf(ArrayBuffer)
    }
  })

  it('draws a safe prime: (p - 1) / 2 is prime too, and for no `add` the top two bits are set', () => {
    for (const bits of [3, 6, 7, 8, 9, 12, 16, 24, 32, 48, 64]) {
      for (let round = 0; round < 3; round++) {
        const prime = drawn(bits, { safe: true })
        expect(nodeCrypto.checkPrimeSync((prime - 1n) / 2n), `(${String(prime)} - 1) / 2`).toBe(true)
        expect(prime >> BigInt(bits - 2)).toBe(3n)
      }
    }
    expect(drawn(3, { safe: true })).toBe(7n)
    expect(drawn(6, { safe: true })).toBe(59n)
  }, 60_000)

  it('keeps p = rem (mod add), with p = 1 for an `add` alone and p = 3 for a safe prime with an `add` alone', () => {
    const cases: Array<[number, bigint, bigint | undefined, boolean]> = [
      [24, 2n, undefined, false], [24, 3n, undefined, false], [24, 4n, undefined, false], [24, 7n, undefined, false], [24, 60n, undefined, false],
      [24, 4n, undefined, true], [24, 5n, undefined, true], [24, 8n, undefined, true], [24, 10n, undefined, true], [24, 16n, undefined, true],
      [24, 8n, 3n, false], [24, 8n, 7n, true], [24, 5n, 4n, true], [24, 7n, 6n, false], [24, 12n, 11n, true], [24, 24n, 23n, true], [24, 11n, 10n, true],
      [64, 2n ** 40n, 5n, false], [64, 2n ** 40n + 1n, 6n, false], [64, 2n ** 50n, 1n, false], [96, 2n ** 70n, 11n, true],
      [8, 129n, 2n, false], [10, 1n, 0n, false], [32, 1n, 0n, true]
    ]
    for (const [bits, add, rem, safe] of cases) {
      for (let round = 0; round < 3; round++) {
        const prime = drawn(bits, { add, rem, safe })
        expect(prime % add, `${String(prime)} mod ${String(add)}`).toBe((rem ?? (safe ? 3n : 1n)) % add)
        if (safe) expect(nodeCrypto.checkPrimeSync((prime - 1n) / 2n), `(${String(prime)} - 1) / 2`).toBe(true)
      }
    }
  }, 60_000)

  it('reads `add` and `rem` from a bigint, an ArrayBuffer, a TypedArray, a DataView or a Buffer, as bytes', () => {
    const four = [4n, Buffer.from([4]), new Uint8Array([0, 4]), new Uint8Array([4]).buffer, new DataView(new Uint8Array([4]).buffer), new Uint8Array([9, 4, 9]).subarray(1, 2)]
    for (const add of four) {
      const prime = generatePrimeSync(16, { add, rem: Buffer.from([3]), bigint: true }) as bigint
      expect(prime % 4n).toBe(3n)
      expect(nodeCrypto.checkPrimeSync(prime)).toBe(true)
    }
    const prime = generatePrimeSync(16, { add: new Uint16Array([0x0400]), rem: 3n, bigint: true }) as bigint
    expect(prime % 4n).toBe(3n)
  })

  it('answers the one prime of a class that has one: add 129 rem 2 below 8 bits, and add 4 rem 3 at 3 bits', () => {
    expect(generatePrimeSync(8, { add: 129n, rem: 2n, bigint: true })).toBe(131n)
    expect(generatePrimeSync(3, { add: 4n, rem: 3n, bigint: true })).toBe(7n)
    expect(generatePrimeSync(3, { add: 4n, rem: 3n, safe: true, bigint: true })).toBe(7n)
    expect(generatePrimeSync(2, { bigint: true })).toBe(3n)
    expect(generatePrimeSync(2, { add: 3n, rem: 0n, bigint: true })).toBe(3n)
  })

  it('refuses a size, options, `add` or `rem` with Node\'s code and words', () => {
    const sizes = [undefined, 0, -1, 1.5, '8', 8n, 2 ** 31, NaN, Infinity, -0, -(2 ** 33), 2 ** 33, null, {}]
    for (const size of sizes) expectSameOutcome('generatePrimeSync', size)
    const options = [null, 'x', 5, [], () => undefined, { safe: 1 }, { safe: null }, { bigint: 1 }, { bigint: null }, { add: 'x' }, { add: 3 }, { rem: 3 }, { add: -3n },
      { add: 4n, rem: -3n }, { add: [4] }, { add: null }, { rem: null }, { add: 4n, rem: 'x' }, { add: 2n ** 9n, rem: 'y' }, { add: -1n, rem: 'y' }, { add: 0n, rem: -1n },
      { safe: 1, add: 'x' }, { bigint: 1, add: 'x' }, { add: 300n }, { add: 2n ** 8n }, { add: 2n ** 40n }, { add: 3n, rem: 3n }, { add: 3n, rem: 4n }, { add: 4n, rem: 2n ** 70n },
      { add: 4n, rem: 4n }, { add: Buffer.alloc(1), rem: 3n }, { add: Buffer.alloc(0), rem: Buffer.from([3]) }, { add: new Uint8Array([9]), rem: 9n }, Object.create({ safe: 1 }),
      { add: new Uint8Array(40) }, { add: 2n ** 12n, rem: 3n }, { rem: -1n }]
    for (const option of options) expectSameOutcome('generatePrimeSync', 8, option)
    expect(outcome(() => generatePrimeSync(8, undefined))).toHaveProperty('value')
    expect(outcome(() => generatePrimeSync(8, new Map()))).toHaveProperty('value')
    expect(outcome(() => generatePrimeSync(8, Object.create(null)))).toHaveProperty('value')
  })

  it('ignores `rem` without `add`, and a non-empty `add` that is zero is OpenSSL\'s division by zero', () => {
    expect(outcome(() => generatePrimeSync(16, { rem: 2n ** 40n }))).toHaveProperty('value')
    for (const zero of [0n, Buffer.alloc(0), Buffer.alloc(2), new ArrayBuffer(1)]) expectSameOutcome('generatePrimeSync', 8, { add: zero })
    expect(outcome(() => generatePrimeSync(8, { add: 0n }))).toEqual({ name: 'Error', code: undefined, message: 'error:01800067:bignum routines::div by zero' })
  })

  it('throws OpenSSL\'s error for a size no prime can have, as Node does', () => {
    for (const [bits, options] of [[1, {}], [1, { bigint: true }], [2, { safe: true }], [4, { safe: true }], [5, { safe: true }], [1, { safe: true }]] as const) {
      expectSameOutcome('generatePrimeSync', bits, options)
    }
    expect(outcome(() => generatePrimeSync(1))).toEqual({ name: 'Error', code: undefined, message: 'error:01800076:bignum routines::bits too small' })
    // The guest is Linux: Node 24.11.1 there answers OpenSSL's malloc failure. Node on macOS and Windows answers 'bignum too
    // long' for the same call, so the host's Node is the claim only on Linux.
    const linux = { name: 'Error', code: undefined, message: 'error:078C0100:common libcrypto routines::malloc failure' }
    expect(outcome(() => generatePrimeSync(2 ** 31 - 1))).toEqual(linux)
    if (process.platform === 'linux') expect(outcome(() => nodeCrypto.generatePrimeSync(2 ** 31 - 1))).toEqual(linux)
  })

  it('throws for a request no prime of the size fits, where OpenSSL searches forever or answers a prime of another size', () => {
    const hangs: Array<[number, Record<string, unknown>]> = [
      [8, { add: 4n, rem: 2n }], [8, { add: 2n, rem: 0n }], [8, { add: 3n, rem: 0n }], [8, { add: 6n, rem: 1n, safe: true }], [16, { add: 12n, rem: 1n, safe: true }],
      [16, { add: 12n, rem: 5n, safe: true }], [16, { add: 12n, rem: 7n, safe: true }], [16, { add: 12n, rem: 3n, safe: true }], [8, { add: 129n, rem: 1n }],
      [8, { add: 255n }], [8, { add: 128n, rem: 0n }], [64, { add: 6n, rem: 3n }], [64, { add: 2n ** 40n, rem: 2n ** 20n }], [64, { add: 9n, rem: 3n, safe: true }],
      [64, { add: 60n, safe: true }], [64, { add: 30n, safe: true }], [64, { add: 8n, rem: 1n, safe: true }], [4096, { add: 3n, rem: 0n }]
    ]
    for (const [bits, options] of hangs) {
      const failure = outcome(() => generatePrimeSync(bits, options))
      expect(failure, JSON.stringify([bits, String(options.add), String(options.rem), options.safe])).toMatchObject({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: 'no prime of the requested size satisfies options.add and options.rem' })
    }
  })

  it('throws, where Node answers a prime of 9 bits for an 8-bit request, since the size is exact', () => {
    for (const [add, rem] of [[128n, 1n], [100n, 3n], [200n, 3n], [255n, 254n]] as const) {
      const overshoot = bitsOf(nodeCrypto.generatePrimeSync(8, { add, rem, bigint: true }))
      expect(overshoot).toBeGreaterThan(8)
      expect(outcome(() => generatePrimeSync(8, { add, rem }))).toMatchObject({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE' })
    }
  })

  it('draws a different prime each time', () => {
    const seen = new Set<bigint>()
    for (let round = 0; round < 12; round++) seen.add(generatePrimeSync(64, { bigint: true }) as bigint)
    expect(seen.size).toBeGreaterThan(10)
  })

  it('draws from getRandomValues in calls of 65536 bytes at most, which is all it takes', () => {
    const calls: number[] = []
    const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto) as (array: ArrayBufferView) => ArrayBufferView
    globalThis.crypto.getRandomValues = ((array: ArrayBufferView) => {
      if (array.byteLength > 65536) throw new Error('QuotaExceededError')
      calls.push(array.byteLength)
      return real(array)
    }) as never
    try {
      const wide = randomBits(1_000_003)
      expect(bitLength(wide)).toBeLessThanOrEqual(1_000_003)
      expect(bitLength(wide)).toBeGreaterThan(999_900)
      generatePrimeSync(64)
    } finally {
      globalThis.crypto.getRandomValues = real as never
    }
    expect(calls.length).toBeGreaterThan(1)
  })
})

describe('generatePrime', () => {
  const call = async (...args: unknown[]): Promise<{ error: unknown, result: unknown, arguments: number }> => await new Promise((resolve) => {
    ;(generatePrime as (...rest: unknown[]) => void)(...args, (...got: unknown[]) => { resolve({ error: got[0], result: got[1], arguments: got.length }) })
  })

  it('calls back with no error and the prime, later, and returns undefined', async () => {
    let early = true
    let returned: unknown = 'unset'
    const answer = new Promise<unknown[]>((resolve) => {
      returned = generatePrime(64, (...got: unknown[]) => { expect(early).toBe(false); resolve(got) })
    })
    early = false
    expect(returned).toBeUndefined()
    const [error, prime] = await answer
    expect(error).toBeUndefined()
    expect(prime).toBeInstanceOf(ArrayBuffer)
    expect(nodeCrypto.checkPrimeSync(prime as ArrayBuffer)).toBe(true)
    expect((prime as ArrayBuffer).byteLength).toBe(8)
    const withOptions = await call(32, { bigint: true, safe: true })
    expect(withOptions.error).toBeUndefined()
    expect(withOptions.arguments).toBe(2)
    expect(nodeCrypto.checkPrimeSync(((withOptions.result as bigint) - 1n) / 2n)).toBe(true)
    expect(bitsOf(withOptions.result as bigint)).toBe(32)
    const inClass = await call(64, { add: 10n, rem: 3n, bigint: true })
    expect((inClass.result as bigint) % 10n).toBe(3n)
  })

  it('delivers an OpenSSL error through the callback, as Node does, and throws a refused argument', async () => {
    for (const [bits, options] of [[1, {}], [4, { safe: true }], [8, { add: 0n }]] as const) {
      const nodeAnswer = await new Promise<unknown>((resolve) => { nodeCrypto.generatePrime(bits, options, (error) => { resolve(error) }) })
      const answer = (await call(bits, options)).error as Error
      expect(answer).toBeInstanceOf(Error)
      expect({ name: answer.name, message: answer.message, code: (answer as { code?: string }).code }).toEqual({ name: 'Error', message: (nodeAnswer as Error).message, code: undefined })
    }
    const unreachable = (await call(8, { add: 4n, rem: 2n })).error as Error
    expect(unreachable).toMatchObject({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE' })
    const calls: unknown[][] = [
      [8], [8, 5], ['a', () => 1], ['a'], [0], [8, 'x', () => 1], [8, { safe: 1 }, () => 1], [8, { safe: 1 }], [8, { safe: 1 }, 5], [8, { add: 1 }, 5], [8, { add: 1 }],
      [8, null, () => 1], [8, undefined, () => 1], [8, { add: 300n }, () => 1], [8, { add: 2n ** 8n }, () => 1], [8, { add: 3n, rem: 3n }, () => 1], [8, { add: 3n, rem: 4n }, () => 1],
      [8, { add: -3n }, () => 1], [8, { add: 'x' }, () => 1], [8, [], () => 1], [2 ** 31, () => 1]
    ]
    for (const args of calls) {
      const expected = outcome(() => (nodeCrypto.generatePrime as (...rest: unknown[]) => unknown)(...args))
      const actual = outcome(() => (generatePrime as (...rest: unknown[]) => unknown)(...args))
      expect(actual, `generatePrime(${args.map(String).join(', ')})`).toEqual(expected)
    }
  })

  it('computes in slices: a timer set after the call fires before a long search calls back', async () => {
    const order: string[] = []
    const finished = new Promise<bigint>((resolve) => {
      generatePrime(1536, { bigint: true }, (_error, prime) => { order.push('callback'); resolve(prime as bigint) })
    })
    setTimeout(() => order.push('timer'), 0)
    const prime = await finished
    expect(order).toEqual(['timer', 'callback'])
    expect(bitsOf(prime)).toBe(1536)
    expect(nodeCrypto.checkPrimeSync(prime)).toBe(true)
  }, 60_000)

  it('makes a throw of the callback the process\'s uncaught exception', async () => {
    const capture = await capturing(async () => {
      generatePrime(16, () => { throw new Error('generatePrime callback threw') })
      await sleep(100)
    })
    expectUncaught(capture, ['generatePrime callback threw'])
  })
})

describe('what a prime of the shim is held to', () => {
  it('a prime of 1024 bits passes Node\'s check, and the shim finds a prime of Node\'s as prime', () => {
    const mine = generatePrimeSync(1024, { bigint: true }) as bigint
    expect(bitsOf(mine)).toBe(1024)
    expect(nodeCrypto.checkPrimeSync(mine, { checks: 64 })).toBe(true)
    expect(checkPrimeSync(nodeCrypto.generatePrimeSync(1024, { bigint: true }))).toBe(true)
  }, 60_000)
})
