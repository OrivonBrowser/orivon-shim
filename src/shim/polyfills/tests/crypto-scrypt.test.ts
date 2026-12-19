// `crypto.scrypt` and `scryptSync` (polyfills/crypto-kdf.ts): the keys of RFC 7914, the options Node reads and the
// words it uses for each, the limits OpenSSL puts on the cost, and every argument error, each held to Node's own
// `node:crypto`.

import { execFileSync } from 'node:child_process'
import { scrypt as nodeScrypt, scryptSync as nodeScryptSync } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { Buffer as PageBuffer } from '../buffer.js'
import crypto, { scrypt, scryptSync } from '../crypto.js'
import { callbackOutcome, hexOf, outcomeOf, WRONG_VALUES, type Outcome } from './crypto-kdf-compare.js'

/** The progress the engine reports for a synchronous derivation: how many times, and the fraction of the last report. */
const progress = vi.hoisted(() => ({ reports: 0, last: 0 }))

vi.mock('@noble/hashes/scrypt.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@noble/hashes/scrypt.js')>()
  return {
    ...actual,
    scrypt: (password: Uint8Array | string, salt: Uint8Array | string, options: Parameters<typeof actual.scrypt>[2]) => actual.scrypt(password, salt, {
      ...options,
      onProgress: (fraction: number) => { progress.reports++; progress.last = fraction }
    })
  }
})

type Sync = (...args: unknown[]) => Buffer
const shimSync = scryptSync as unknown as Sync
const nodeSync = nodeScryptSync as unknown as Sync

/**
 * Node's answers in a process of its own, for several costs. Node words a refused cost from what OpenSSL left in its
 * error queue: an `N` that is no power of two has no reason of its own, so it says the reason of whatever failed before
 * it in the same process. A process that has only met such costs has none to repeat.
 */
function freshNode (optionSets: readonly unknown[]): Outcome[] {
  const script = `const c = require('node:crypto'); const out = []; for (const options of ${JSON.stringify(optionSets)}) { try { out.push({ value: c.scryptSync('p', 's', 16, options).toString('hex') }) } catch (e) { out.push({ error: { name: e.name, code: e.code, message: e.message } }) } } process.stdout.write(JSON.stringify(out))`
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' } })) as Outcome[]
}

/** An outcome without the reason OpenSSL's queue may add to "Invalid scrypt params", for the comparisons that do not stand on their own process. */
function withoutReason (outcome: Outcome): Outcome {
  if (!('error' in outcome)) return outcome
  return { error: { ...outcome.error, message: outcome.error.message.replace(/^(Invalid scrypt params): error:.*$/, '$1') } }
}

/** The test vectors of RFC 7914 section 12 that fit a unit test (the fourth asks for a gigabyte). */
const RFC_7914: ReadonlyArray<readonly [string, string, string, { N: number, r: number, p: number }, string]> = [
  ['1', '', '', { N: 16, r: 1, p: 1 }, '77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906'],
  ['2', 'password', 'NaCl', { N: 1024, r: 8, p: 16 }, 'fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640'],
  ['3', 'pleaseletmein', 'SodiumChloride', { N: 16384, r: 8, p: 1 }, '7023bdcb3afd7348461c06cd81fd38ebfda8fbba904f8e3ea9b543f6545da1f2d5432955613f0fcf62d49705242a9af9e61e85dc0d651e40dfcf017b45575887']
]

describe('crypto.scryptSync', () => {
  it('is the same function by name and by default export, and no longer a refusal', () => {
    expect(crypto.scryptSync).toBe(scryptSync)
    expect(crypto.scrypt).toBe(scrypt)
  })

  it.each(RFC_7914)('derives the key of RFC 7914 test %s, as Node does', (_name, password, salt, options, key) => {
    const derived = scryptSync(password, salt, 64, options)
    expect(derived).toBeInstanceOf(PageBuffer)
    expect(derived.toString('hex')).toBe(key)
    expect(nodeScryptSync(password, salt, 64, options).toString('hex')).toBe(key)
  })

  it('answers a Buffer, of the length asked, and an empty one for none', () => {
    for (const keylen of [0, 1, 16, 63, 64, 65, 100, 1000]) {
      const derived = scryptSync('p', 's', keylen, { N: 16 })
      expect(derived).toBeInstanceOf(PageBuffer)
      expect(derived.length).toBe(keylen)
      expect(derived.toString('hex')).toBe(nodeScryptSync('p', 's', keylen, { N: 16 }).toString('hex'))
    }
  })

  it('reads the options Node reads, each in its short and its long name, and no option as the defaults', () => {
    const optionSets: ReadonlyArray<readonly [string, unknown]> = [
      ['none', undefined], ['empty', {}], ['null', null], ['a number', 5], ['a string', 'abc'], ['the defaults written out', { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 }],
      ['short names', { N: 32, r: 2, p: 3 }], ['long names', { cost: 32, blockSize: 2, parallelization: 3 }], ['N 0, r 0 and p 0 as the defaults', { N: 0, r: 0, p: 0 }],
      ['maxmem 0 as the default', { N: 1024, maxmem: 0 }], ['undefined values', { N: undefined, r: undefined, cost: 64 }], ['a large block size', { N: 8, r: 64, p: 1 }],
      ['a large parallelization', { N: 8, r: 1, p: 200 }], ['an N of 2', { N: 2, r: 1, p: 1 }], ['a null-prototype object', Object.assign(Object.create(null) as object, { N: 16 })]
    ]
    for (const [label, options] of optionSets) {
      expect(withoutReason(outcomeOf(() => shimSync('pass', 'salt', 24, options))), label).toEqual(withoutReason(outcomeOf(() => nodeSync('pass', 'salt', 24, options))))
    }
  })

  it('takes a string, a Buffer, any view with its offset, an ArrayBuffer or a SharedArrayBuffer for password and salt', () => {
    const whole = new Uint8Array(32).map((_, index) => index * 5 + 1)
    const forms: ReadonlyArray<readonly [string, () => unknown]> = [
      ['a string', () => 'pässword 中'], ['an empty string', () => ''], ['a Buffer', () => Buffer.from('abc')], ['a window of a buffer', () => new Uint8Array(whole.buffer, 3, 9)],
      ['a Uint16Array', () => new Uint16Array(whole.buffer, 2, 4)], ['a DataView', () => new DataView(whole.buffer, 5, 7)], ['an ArrayBuffer', () => whole.slice(0, 11).buffer],
      ['a SharedArrayBuffer', () => new SharedArrayBuffer(6)], ['a lone surrogate', () => 'a\ud800b']
    ]
    for (const [label, make] of forms) {
      expect(outcomeOf(() => shimSync(make(), 'salt', 16, { N: 16 })), `password as ${label}`).toEqual(outcomeOf(() => nodeSync(make(), 'salt', 16, { N: 16 })))
      expect(outcomeOf(() => shimSync('password', make(), 16, { N: 16 })), `salt as ${label}`).toEqual(outcomeOf(() => nodeSync('password', make(), 16, { N: 16 })))
    }
  })

  it('derives with the defaults, N 16384 and r 8, in the 2 * N * p block mixes RFC 7914 names and no more', () => {
    // The engine reports its progress after every ten-thousandth of its block mixes (at least one) and once at the end,
    // so the number of reports is the number of block mixes it did, counted, whatever the speed of the machine.
    const reportsFor = ({ N, r, p }: { N: number, r: number, p: number }): number => {
      progress.reports = 0
      progress.last = 0
      scryptSync('password', 'salt', 32, { N, r, p })
      return progress.reports
    }
    const reportsExpected = ({ N, p }: { N: number, p: number }): number => { const total = 2 * N * p; return Math.ceil(total / Math.max(Math.floor(total / 10_000), 1)) }
    for (const cost of [{ N: 16, r: 1, p: 1 }, { N: 1024, r: 8, p: 2 }, { N: 4096, r: 2, p: 1 }]) {
      expect(reportsFor(cost), JSON.stringify(cost)).toBe(reportsExpected(cost))
      expect(progress.last).toBe(1)
    }
    progress.reports = 0
    progress.last = 0
    expect(scryptSync('password', 'salt', 32).toString('hex')).toBe(nodeScryptSync('password', 'salt', 32).toString('hex'))
    expect(progress.reports).toBe(reportsExpected({ N: 16_384, p: 1 }))
    expect(progress.last).toBe(1)
  })

  describe('refuses the cost OpenSSL refuses, with the words Node uses', () => {
    // One process answers an `N` that is no power of two without a reason, and a cost past `maxmem` with the reason
    // OpenSSL queued: so the reason is only in the answer of a process that has not met the first kind before.
    const costs: ReadonlyArray<readonly [string, unknown]> = [
      ['N 3', { N: 3 }], ['N 1', { N: 1 }], ['N 2^20 past the default maxmem', { N: 2 ** 20 }], ['p 2^30', { p: 2 ** 30 }], ['p and r at their ends', { p: 2 ** 30 - 1, N: 2, r: 1 }],
      ['r 2^30', { r: 2 ** 30, N: 2 }], ['r 2^32 - 1', { r: 2 ** 32 - 1, N: 2 }], ['maxmem 1', { maxmem: 1 }], ['maxmem 1 for the smallest cost', { N: 2, r: 1, p: 1, maxmem: 1 }],
      ['the smallest cost with maxmem 1000', { N: 2, r: 1, p: 1, maxmem: 1000 }], ['N 2^15 with r 8', { N: 2 ** 15 }], ['N 2^15 with a larger maxmem', { N: 2 ** 15, maxmem: 2 ** 25 }],
      ['16 MiB and a byte', { N: 2 ** 14, r: 8, p: 1, maxmem: 16 * 1024 * 1024 + 1 }], ['16 MiB and a mebibyte', { N: 2 ** 14, r: 8, p: 1, maxmem: 17 * 1024 * 1024 }],
      ['N 2^16 with r 1', { N: 2 ** 16, r: 1, maxmem: 2 ** 30 }], ['N 2^32 - 1', { N: 2 ** 32 - 1 }], ['N 2^17 with r 1', { N: 2 ** 17, r: 1, p: 1, maxmem: 2 ** 53 - 1 }],
      ['N 4, r 1 and p 2^30', { N: 4, r: 1, p: 2 ** 30 }], ['N 3 and r 1', { N: 3, r: 1 }], ['N 0 and r 1 and p 3', { N: 0, r: 1, p: 3 }]
    ]
    it('for each cost of a table that crosses every bound', () => {
      const bare: Array<readonly [string, unknown, Outcome]> = []
      for (const [label, options] of costs) {
        const shimAnswer = outcomeOf(() => shimSync('p', 's', 16, options))
        if ('error' in shimAnswer && shimAnswer.error.message === 'Invalid scrypt params') bare.push([label, options, shimAnswer])
        else expect(shimAnswer, label).toEqual(outcomeOf(() => nodeSync('p', 's', 16, options)))
      }
      // The costs with no reason of their own are held to Node in a process that has not queued one.
      expect(bare.map(([label]) => label)).toEqual(['N 3', 'N 1', 'N 2^32 - 1', 'N 3 and r 1'])
      expect(bare.map(([, , answer]) => answer)).toEqual(freshNode(bare.map(([, options]) => options)))
    })

    it('to the byte of maxmem: the workspace of N 1024 and r 8 is 1,051,648 bytes', () => {
      for (const maxmem of [1_051_647, 1_051_648, 1_051_649]) {
        expect(outcomeOf(() => shimSync('p', 's', 16, { N: 1024, r: 8, p: 1, maxmem })), String(maxmem)).toEqual(outcomeOf(() => nodeSync('p', 's', 16, { N: 1024, r: 8, p: 1, maxmem })))
      }
    })
  })

  describe('answers a wrong argument with the error Node answers, to the word', () => {
    // The options are not checked as a whole: what is read of them is the case that follows.
    const position: ReadonlyArray<readonly [string, number]> = [['password', 0], ['salt', 1], ['keylen', 2]]
    for (const [name, index] of position) {
      it(`for the ${name}`, () => {
        for (const [label, value] of WRONG_VALUES) {
          const args: unknown[] = ['pass', 'salt', 16, { N: 16 }]
          args[index] = value
          expect(withoutReason(outcomeOf(() => shimSync(...args))), `${name} as ${label}`).toEqual(withoutReason(outcomeOf(() => nodeSync(...args))))
        }
      })
    }

    it('for each option, in the short and the long name', () => {
      for (const option of ['N', 'r', 'p', 'cost', 'blockSize', 'parallelization', 'maxmem']) {
        for (const [label, value] of WRONG_VALUES) {
          // The cost stays small, so a value that is a valid one derives in no time.
          const options = option === 'N' || option === 'cost' ? { [option]: value } : { N: 16, [option]: value }
          expect(withoutReason(outcomeOf(() => shimSync('pass', 'salt', 16, options))), `${option} as ${label}`).toEqual(withoutReason(outcomeOf(() => nodeSync('pass', 'salt', 16, options))))
        }
      }
    })

    it('for a key length out of range or not an integer', () => {
      for (const keylen of [-1, 1.5, 2 ** 31, 2 ** 32, NaN, Infinity, '16', null]) {
        expect(withoutReason(outcomeOf(() => shimSync('p', 's', keylen, { N: 16 }))), String(keylen)).toEqual(withoutReason(outcomeOf(() => nodeSync('p', 's', keylen, { N: 16 }))))
      }
    })

    it('for both names of one option, in either order', () => {
      for (const options of [{ N: 16, cost: 16 }, { r: 1, blockSize: 1 }, { p: 1, parallelization: 1 }, { cost: 16, N: 16 }, { N: undefined, cost: 16 }, { N: 'x', cost: 16 }, { N: 16, cost: 'x' }]) {
        expect(outcomeOf(() => shimSync('p', 's', 16, options)), JSON.stringify(options)).toEqual(outcomeOf(() => nodeSync('p', 's', 16, options)))
      }
    })
  })

  it('says a derivation that fails once started is "Deriving bits failed", where Node derives a key too long for a page', () => {
    // 2^29 bytes or more is more than the JavaScript derivation makes (Node makes it, in seconds and with 2 GiB).
    const failure = outcomeOf(() => scryptSync('p', 's', 2 ** 30, { N: 2, r: 1, p: 1 }))
    expect(failure).toEqual({ error: expect.objectContaining({ name: 'Error', message: 'Deriving bits failed' }) })
    try { scryptSync('p', 's', 2 ** 30, { N: 2, r: 1, p: 1 }) } catch (error) { expect((error as Error).cause).toBeInstanceOf(RangeError) }
  })
})

describe('crypto.scrypt', () => {
  const shim = scrypt as unknown as (...args: unknown[]) => void
  const node = nodeScrypt as unknown as (...args: unknown[]) => void

  it('gives the callback null and a Buffer, after the call has returned, with the options or without', async () => {
    let early = true
    const withOptions = await new Promise<{ error: Error | null, key: Buffer }>((resolve) => {
      scrypt('password', 'salt', 32, { N: 16 }, (error: Error | null, key: Buffer) => {
        expect(early).toBe(false)
        resolve({ error, key })
      })
      early = false
    })
    expect(withOptions.error).toBeNull()
    expect(withOptions.key).toBeInstanceOf(PageBuffer)
    expect(hexOf(withOptions.key)).toBe(hexOf(nodeScryptSync('password', 'salt', 32, { N: 16 })))
    expect(await callbackOutcome((callback) => { shim('password', 'salt', 32, callback) })).toEqual({ value: hexOf(nodeScryptSync('password', 'salt', 32)) })
  })

  it.each(RFC_7914)('derives the key of RFC 7914 test %s', async (_name, password, salt, options, key) => {
    expect(await callbackOutcome((callback) => { shim(password, salt, 64, options, callback) })).toEqual({ value: key })
  })

  it('gives the page back to its event loop while it works, and not before the work is done', async () => {
    const order: string[] = []
    setTimeout(() => { order.push('timer') }, 0)
    await callbackOutcome((callback) => { shim('password', 'salt', 32, { N: 16384, r: 8, p: 1 }, (...args: unknown[]) => { order.push('callback'); (callback as (...rest: unknown[]) => void)(...args) }) })
    expect(order).toEqual(['timer', 'callback'])
  })

  it('throws what Node throws before it starts, even with a callback, and calls back what Node calls back with after', async () => {
    const cases: ReadonlyArray<readonly [string, unknown[]]> = [
      ['a cost that is no power of two', ['p', 's', 16, { N: 3 }]], ['a cost past maxmem', ['p', 's', 16, { N: 2 ** 20 }]], ['no password', [undefined, 's', 16, {}]],
      ['a key length of 0', ['p', 's', 0, { N: 16 }]], ['both names of N', ['p', 's', 16, { N: 16, cost: 16 }]], ['a wrong option', ['p', 's', 16, { r: 'x' }]], ['no options', ['p', 's', 16]]
    ]
    for (const [label, args] of cases) {
      expect(withoutReason(await callbackOutcome((callback) => { shim(...args, callback) })), label).toEqual(withoutReason(await callbackOutcome((callback) => { node(...args, callback) })))
    }
  })

  it('wants a function for the callback, and looks at the other arguments first, as Node does', () => {
    for (const asked of [
      ['p', 's', 16], ['p', 's', 16, { N: 16 }], ['p', 's', 16, { N: 3 }], ['p', 's', 16, { N: 'x' }], ['p', 's', 16, { N: 16 }, undefined], ['p', 's', 16, { N: 16 }, 5], ['p', 's', 16, 5],
      ['p', 's', 16, undefined, undefined], ['p', 's', 16, null, () => {}], ['p', 's', 16, { N: 3 }, undefined], [5, 's', 16, () => {}]
    ]) {
      expect(withoutReason(outcomeOf(() => { shim(...asked) })), JSON.stringify(asked)).toEqual(withoutReason(outcomeOf(() => { node(...asked) })))
    }
  })
})
