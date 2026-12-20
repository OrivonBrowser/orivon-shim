// `crypto.argon2` and `argon2Sync` (polyfills/crypto-kdf.ts): the tags of RFC 9106, the three variants over a table of
// costs, the forms of every byte argument, and every argument error, each held to Node's own `node:crypto`.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Buffer as PageBuffer } from '../buffer.js'
import crypto, { argon2, argon2Sync } from '../crypto.js'
import { callbackOutcome, hexOf, outcomeOf, WRONG_VALUES } from './crypto-kdf-compare.js'

const nodeArgon2 = (nodeCrypto as unknown as { argon2: (...args: unknown[]) => void }).argon2
const nodeArgon2Sync = (nodeCrypto as unknown as { argon2Sync: (...args: unknown[]) => Buffer }).argon2Sync
const shimSync = argon2Sync as unknown as (...args: unknown[]) => Buffer
const shim = argon2 as unknown as (...args: unknown[]) => void

const BASE = { message: 'password', nonce: 'saltsalt', parallelism: 1, tagLength: 32, memory: 8, passes: 1 }
const TYPES = ['argon2d', 'argon2i', 'argon2id'] as const

/** RFC 9106 section 5: 32 bytes of 0x01 as the password, 16 of 0x02 as the salt, 8 of 0x03 as the secret and 12 of 0x04 as associated data. */
const RFC_9106 = {
  message: new Uint8Array(32).fill(1), nonce: new Uint8Array(16).fill(2), secret: new Uint8Array(8).fill(3), associatedData: new Uint8Array(12).fill(4),
  parallelism: 4, tagLength: 32, memory: 32, passes: 3
}
const RFC_9106_TAGS: Readonly<Record<(typeof TYPES)[number], string>> = {
  argon2d: '512b391b6f1162975371d30919734294f868e3be3984f3c1a13a4db9fabe4acb',
  argon2i: 'c814d9d1dc7f37aa13f0d77f2494bda1c8de6b016dd388d29952a4c4672b6ce8',
  argon2id: '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659'
}

if (typeof nodeArgon2Sync !== 'function') throw new Error('these tests hold argon2 to Node 24.7 and later, which have it')

describe('crypto.argon2Sync', () => {
  it('is the same function by name and by default export, and no longer a refusal', () => {
    expect(crypto.argon2Sync).toBe(argon2Sync)
    expect(crypto.argon2).toBe(argon2)
  })

  it.each(TYPES)('derives the %s tag of RFC 9106, secret and associated data in it, as Node does', (type) => {
    const tag = argon2Sync(type, RFC_9106)
    expect(tag).toBeInstanceOf(PageBuffer)
    expect(tag.toString('hex')).toBe(RFC_9106_TAGS[type])
    expect(nodeArgon2Sync(type, RFC_9106).toString('hex')).toBe(RFC_9106_TAGS[type])
  })

  it('makes the tag Node makes for each variant over a table of costs, tag lengths and inputs', () => {
    const costs: ReadonlyArray<Partial<typeof BASE>> = [
      {}, { tagLength: 4 }, { tagLength: 64 }, { tagLength: 65 }, { tagLength: 200 }, { tagLength: 1000 }, { memory: 64, passes: 2 }, { parallelism: 2, memory: 16 }, { parallelism: 3, memory: 100, passes: 2 },
      { parallelism: 4, memory: 64, passes: 3, tagLength: 130 }, { parallelism: 8, memory: 64 }, { memory: 8, passes: 5 }, { memory: 1000, passes: 1 }, { message: '', nonce: '12345678' },
      { message: 'a'.repeat(300), nonce: 'n'.repeat(100) }
    ]
    for (const type of TYPES) {
      for (const cost of costs) {
        const parameters = { ...BASE, ...cost }
        expect(shimSync(type, parameters).toString('hex'), `${type} ${JSON.stringify(cost)}`).toBe(nodeArgon2Sync(type, parameters).toString('hex'))
      }
    }
  })

  it('takes the secret and the associated data, each alone, as Node does', () => {
    for (const type of TYPES) {
      for (const extra of [{ secret: 'k' }, { associatedData: 'ad' }, { secret: '', associatedData: '' }, { secret: Buffer.alloc(100, 7), associatedData: Buffer.alloc(100, 9) }, { secret: undefined, associatedData: undefined }]) {
        const parameters = { ...BASE, memory: 16, ...extra }
        expect(outcomeOf(() => shimSync(type, parameters)), `${type} ${JSON.stringify(Object.keys(extra))}`).toEqual(outcomeOf(() => nodeArgon2Sync(type, parameters)))
      }
    }
  })

  it('takes a string, a Buffer, any view with its offset, an ArrayBuffer or a SharedArrayBuffer for message, nonce, secret and associated data', () => {
    const whole = new Uint8Array(64).map((_, index) => index * 3 + 1)
    const forms: ReadonlyArray<readonly [string, () => unknown]> = [
      ['a string', () => 'päss中word'], ['a Buffer', () => Buffer.from('abcdefghij')], ['a window of a buffer', () => new Uint8Array(whole.buffer, 3, 12)],
      ['a Uint16Array', () => new Uint16Array(whole.buffer, 2, 8)], ['a DataView', () => new DataView(whole.buffer, 5, 14)], ['an ArrayBuffer', () => whole.slice(0, 20).buffer],
      ['a SharedArrayBuffer', () => new SharedArrayBuffer(10)], ['a lone surrogate', () => 'abcdefg\ud800h']
    ]
    for (const field of ['message', 'nonce', 'secret', 'associatedData'] as const) {
      for (const [label, make] of forms) {
        const parameters = { ...BASE, memory: 16, [field]: make() }
        expect(outcomeOf(() => shimSync('argon2id', parameters)), `${field} as ${label}`).toEqual(outcomeOf(() => nodeArgon2Sync('argon2id', parameters)))
      }
    }
  })

  it('reads the parameters of a plain object or of any object with those properties', () => {
    class Parameters { message = 'password'; nonce = 'saltsalt'; parallelism = 1; tagLength = 16; memory = 8; passes = 1 }
    expect(outcomeOf(() => shimSync('argon2id', new Parameters()))).toEqual(outcomeOf(() => nodeArgon2Sync('argon2id', new Parameters())))
    const withGetters = { get message () { return 'password' }, nonce: 'saltsalt', parallelism: 1, tagLength: 16, memory: 8, passes: 1 }
    expect(outcomeOf(() => shimSync('argon2id', withGetters))).toEqual(outcomeOf(() => nodeArgon2Sync('argon2id', withGetters)))
  })

  describe('answers a wrong argument with the error Node answers, to the word', () => {
    it('for the algorithm', () => {
      for (const [label, value] of [...WRONG_VALUES, ['argon2ID', 'ARGON2ID'], ['argon', 'argon2'], ['a very long string', 'x'.repeat(200)], ['a string with a newline, a tab and a backslash', 'a\nb\t\\'], ['an empty string', ''], ['a lone surrogate', '\ud800'], ['a control character', '\u0001'], ['a string with both quotes', 'it\'s "x"']] as ReadonlyArray<readonly [string, unknown]>) {
        expect(outcomeOf(() => shimSync(value, BASE)), `algorithm as ${label}`).toEqual(outcomeOf(() => nodeArgon2Sync(value, BASE)))
      }
    })

    it('for the parameters, and for each of their properties', () => {
      for (const [label, value] of WRONG_VALUES) {
        expect(outcomeOf(() => shimSync('argon2id', value)), `parameters as ${label}`).toEqual(outcomeOf(() => nodeArgon2Sync('argon2id', value)))
      }
      for (const field of ['message', 'nonce', 'parallelism', 'tagLength', 'memory', 'passes'] as const) {
        for (const [label, value] of WRONG_VALUES) {
          const parameters = { ...BASE, [field]: value }
          expect(outcomeOf(() => shimSync('argon2id', parameters)), `${field} as ${label}`).toEqual(outcomeOf(() => nodeArgon2Sync('argon2id', parameters)))
        }
      }
    })

    it('for each limit: the nonce, the lanes, the tag, the memory per lane and the passes, one either side', () => {
      const limits: ReadonlyArray<Partial<typeof BASE>> = [
        { nonce: '1234567' }, { nonce: '12345678' }, { parallelism: 0 }, { parallelism: 2 ** 24 }, { tagLength: 3 }, { tagLength: 4 }, { tagLength: 2 ** 32 }, { memory: 7 },
        { memory: 8 }, { memory: 2 ** 32 }, { parallelism: 2, memory: 15 }, { parallelism: 2, memory: 16 }, { parallelism: 3, memory: 23 }, { passes: 0 }, { passes: -0 }, { passes: 1 }, { passes: 2 ** 32 }, { passes: 1.5 },
        { memory: 8.5 }, { parallelism: 1.5 }, { tagLength: 4.5 }
      ]
      for (const limit of limits) {
        const parameters = { ...BASE, ...limit }
        expect(outcomeOf(() => shimSync('argon2id', parameters)), JSON.stringify(limit)).toEqual(outcomeOf(() => nodeArgon2Sync('argon2id', parameters)))
      }
    })

    it('for a secret or associated data that is no bytes, which Node answers with a failed internal assertion and this build with the argument error', () => {
      for (const field of ['secret', 'associatedData'] as const) {
        for (const [label, value] of WRONG_VALUES) {
          // A string is bytes, and undefined leaves the field out.
          if (value === undefined || typeof value === 'string') continue
          const parameters = { ...BASE, [field]: value }
          expect(outcomeOf(() => nodeArgon2Sync('argon2id', parameters)), `${field} as ${label} in Node`).toEqual({ error: expect.objectContaining({ code: 'ERR_INTERNAL_ASSERTION' }) })
          expect(outcomeOf(() => shimSync('argon2id', parameters)), `${field} as ${label}`).toEqual({ error: expect.objectContaining({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: expect.stringContaining(`The "parameters.${field}" property must be of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView. Received `) }) })
        }
      }
    })
  })

  it('says a derivation that fails once started is "Deriving bits failed", where Node derives a tag too long for a page', () => {
    // A tag of 2^29 bytes or more is more than the JavaScript derivation makes (Node makes it, with a gigabyte).
    const failure = outcomeOf(() => argon2Sync('argon2id', { ...BASE, tagLength: 2 ** 30 }))
    expect(failure).toEqual({ error: expect.objectContaining({ name: 'Error', message: 'Deriving bits failed' }) })
  })
})

describe('crypto.argon2', () => {
  it('gives the callback null and a Buffer, after the call has returned', async () => {
    let early = true
    const result = await new Promise<{ error: Error | null, tag: Buffer }>((resolve) => {
      argon2('argon2id', RFC_9106, (error: Error | null, tag: Buffer) => {
        expect(early).toBe(false)
        resolve({ error, tag })
      })
      early = false
    })
    expect(result.error).toBeNull()
    expect(result.tag).toBeInstanceOf(PageBuffer)
    expect(hexOf(result.tag)).toBe(RFC_9106_TAGS.argon2id)
  })

  it.each(TYPES)('derives the %s tag of RFC 9106', async (type) => {
    expect(await callbackOutcome((callback) => { shim(type, RFC_9106, callback) })).toEqual({ value: RFC_9106_TAGS[type] })
  })

  it('gives the page back to its event loop while it works, and not before the work is done', async () => {
    const order: string[] = []
    setTimeout(() => { order.push('timer') }, 0)
    const parameters = { ...BASE, memory: 16384, passes: 2 }
    await callbackOutcome((callback) => { shim('argon2id', parameters, (...args: unknown[]) => { order.push('callback'); (callback as (...rest: unknown[]) => void)(...args) }) })
    expect(order).toEqual(['timer', 'callback'])
  })

  it('throws what Node throws before it starts, even with a callback, and calls back what Node calls back with after', async () => {
    const cases: ReadonlyArray<readonly [string, unknown[]]> = [
      ['an algorithm that is not one', ['argon2x', BASE]], ['no parameters', ['argon2id']], ['a short nonce', ['argon2id', { ...BASE, nonce: 'short' }]], ['no passes', ['argon2id', { ...BASE, passes: undefined }]],
      ['a long derivation', ['argon2d', { ...BASE, memory: 256, passes: 2, parallelism: 2 }]], ['too little memory', ['argon2i', { ...BASE, parallelism: 2, memory: 15 }]]
    ]
    for (const [label, args] of cases) {
      expect(await callbackOutcome((callback) => { shim(...args, callback) }), label).toEqual(await callbackOutcome((callback) => { nodeArgon2(...args, callback) }))
    }
  })

  it('wants a function for the callback, and looks at the other arguments first, as Node does', () => {
    for (const callback of [undefined, null, 5, 'x', {}, [], Symbol('s')]) {
      expect(outcomeOf(() => { shim('argon2id', BASE, callback) })).toEqual(outcomeOf(() => { nodeArgon2('argon2id', BASE, callback) }))
    }
    expect(outcomeOf(() => { shim('argon2id', { ...BASE, nonce: 'x' }) })).toEqual(outcomeOf(() => { nodeArgon2('argon2id', { ...BASE, nonce: 'x' }) }))
  })

  it('fails a tag too long for a page through the callback, not by throwing', async () => {
    expect(await callbackOutcome((callback) => { shim('argon2id', { ...BASE, tagLength: 2 ** 30 }, callback) })).toEqual({ error: expect.objectContaining({ name: 'Error', message: 'Deriving bits failed' }) })
  })
})
