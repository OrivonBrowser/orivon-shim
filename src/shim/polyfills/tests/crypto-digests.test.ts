// `createHash`, `createHmac`, `Hash`, `Hmac`, `pbkdf2`, `pbkdf2Sync`, `getHashes` and `crypto.constants` of the shim, each
// run beside Node's own `node:crypto`: every name Node takes a digest by and a set it does not, inputs around the block
// boundaries, the classes' errors and stream behaviour, and the argument errors of the derivations.

import * as real from 'node:crypto'
import { describe, expect, it } from 'vitest'
import crypto, * as named from '../crypto.js'
import { plain } from './support/crypto-outcome.js'

type Api = typeof real
const shim = crypto as unknown as Api

/** The value a call returned, or its error with everything OpenSSL puts on one. */
function seen (run: () => unknown): unknown {
  try {
    return { returned: plain(run()) }
  } catch (error) {
    const { name, message, code, library, reason, opensslErrorStack } = error as Error & Record<string, unknown>
    return { threw: { name, message, code, library, reason, opensslErrorStack } }
  }
}

const same = (label: string, run: (api: Api) => unknown): void => {
  expect(seen(() => run(shim)), label).toEqual(seen(() => run(real)))
}

const NOT_DIGESTS = [
  '', 'nope', 'md2', 'sha', 'sha0', 'sha512/224', 'sha-3-256', 'keccak-256', 'kmac128', 'blake2b', 'blake2b256', 'DSA', 'dsaEncryption',
  'rsa-sha', 'id-sha256', 'sha1-2', 'shake_128', 'ssl2-md5', ' sha1', 'sha1\t', 'ripemd128', 'constructor', '__proto__', 'toString'
]
const NAMES = [
  ...real.getHashes(), 'SHA256', 'sha-1', 'SHA-224', 'sha2-256', 'SHA2-384', 'sha-512/224', 'sha2-512/256', 'RSA-SHA512/224', 'dss1',
  'SM3', 'MD5-SHA1', 'ssl3-MD5', 'SHAKE-128', 'shake-256', 'Blake2B-512', 'blake2s-256', 'RIPEMD-160', 'sha1 ', 'sha1  ', 'sha1\0x',
  '1.2.840.113549.2.5', '1.3.14.3.2.26', '2.16.840.1.101.3.4.2.1', '2.16.840.1.101.3.4.2.8', '2.16.840.1.101.3.4.2.11', '2.16.840.1.101.3.4.2.12',
  '1.2.156.10197.1.401', '1.3.36.3.2.1', '1.3.6.1.4.1.1722.12.2.1.16', '1.3.6.1.4.1.1722.12.2.2.8', 'md4', 'RSA-MD4', 'mdc2', 'whirlpool',
  ...NOT_DIGESTS
]

const data = (length: number): Uint8Array => Uint8Array.from({ length }, (_, at) => (at * 31 + 7) & 0xff)

describe('the digests of createHash, createHmac, hash and pbkdf2', () => {
  it('answer every name as Node does, with its digest or its error', () => {
    for (const name of NAMES) {
      same(`createHash ${name}`, (api) => api.createHash(name).update('abc').digest())
      same(`hash ${name}`, (api) => api.hash(name, 'abc'))
      same(`createHmac ${name}`, (api) => api.createHmac(name, 'key').update('abc').digest())
      same(`pbkdf2Sync ${name}`, (api) => api.pbkdf2Sync('password', 'salt', 2, 50, name))
      same(`hkdfSync ${name}`, (api) => Buffer.from(api.hkdfSync(name, 'key', 'salt', 'info', 20)))
    }
  })

  it('give Node\'s digest and MAC for every length around the block boundaries, fed in pieces', () => {
    const digests = ['md5', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'sha512-224', 'sha512-256', 'sha3-224', 'sha3-256', 'sha3-384', 'sha3-512', 'ripemd160', 'blake2b512', 'blake2s256', 'sm3', 'md5-sha1', 'shake128', 'shake256']
    for (const name of digests) {
      for (const length of [0, 1, 55, 56, 63, 64, 65, 111, 112, 127, 128, 129, 135, 136, 168, 169, 1000]) {
        const input = data(length)
        same(`${name} ${String(length)}`, (api) => api.createHash(name).update(input.subarray(0, length >> 1)).update(input.subarray(length >> 1)).digest())
        if (!name.startsWith('shake')) same(`hmac ${name} ${String(length)}`, (api) => api.createHmac(name, input).update(input).digest())
      }
    }
  })

  it('take an output length as Node does, on createHash, hash and copy', () => {
    for (const name of ['shake128', 'shake256', 'md5', 'sha256', 'sha3-256', 'sm3', 'md5-sha1', 'blake2b512', 'md4', 'nope']) {
      for (const outputLength of [undefined, 0, 1, 16, 32, 36, 64, 500, -1, 1.5, '4', null, 2 ** 32]) {
        const options = { outputLength } as never
        same(`${name} ${String(outputLength)}`, (api) => api.createHash(name, options).update('abc').digest())
        same(`hash ${name} ${String(outputLength)}`, (api) => api.hash(name, 'abc', options))
        same(`copy ${name} ${String(outputLength)}`, (api) => api.createHash(name === 'md4' || name === 'nope' ? 'shake128' : name, undefined).update('a').copy(options).digest())
      }
      same(`copy of a length ${name}`, (api) => api.createHash('shake128', { outputLength: 3 } as never).update('a').copy().digest())
    }
  })
})

describe('Hash and Hmac', () => {
  const inputs: unknown[][] = [
    ['abc'], ['616263', 'hex'], ['6162zz', 'hex'], ['abc', 'hex'], ['', 'hex'], ['YWJj', 'base64'], ['YWJj', 'base64url'], ['abc', 'ucs2'],
    ['é', 'latin1'], ['é', 'binary'], ['abc', 'buffer'], ['é', 'nope'], ['abc', 5], ['abc', null], [Buffer.from('abc'), 'hex'],
    [new Uint16Array([1, 2])], [new DataView(new ArrayBuffer(3))], [new ArrayBuffer(2)], [[1, 2]], [5], [undefined], [null], [{}]
  ]
  const ENCODINGS: unknown[] = [undefined, 'hex', 'HEX', 'base64', 'base64url', 'latin1', 'ucs2', 'utf8', 'buffer', 'nope', '', 0, 5, true, null]

  it('read update\'s data and encoding, and digest\'s encoding, as Node does', () => {
    for (const [at, args] of inputs.entries()) {
      same(`update ${String(at)}`, (api) => (api.createHash('sha1').update as (...all: unknown[]) => real.Hash)(...args).digest())
      same(`hmac update ${String(at)}`, (api) => (api.createHmac('sha1', 'k').update as (...all: unknown[]) => real.Hmac)(...args).digest())
    }
    for (const encoding of ENCODINGS) {
      same(`digest ${String(encoding)}`, (api) => api.createHash('sha1').update('abc').digest(encoding as never))
      same(`hmac digest ${String(encoding)}`, (api) => api.createHmac('sha1', 'k').update('abc').digest(encoding as never))
      same(`hmac again ${String(encoding)}`, (api) => { const mac = api.createHmac('sha1', 'k'); mac.digest(); return mac.digest(encoding as never) })
    }
  })

  it('refuse use after digest as Node does, and copy the state before it', () => {
    same('digest twice', (api) => { const h = api.createHash('md5'); h.digest(); return h.digest() })
    same('update after digest', (api) => { const h = api.createHash('md5'); h.digest(); return h.update('a') })
    same('copy after digest', (api) => { const h = api.createHash('md5'); h.digest(); return h.copy() })
    same('hmac update after digest', (api) => { const h = api.createHmac('md5', 'k'); h.digest(); return h.update('a') })
    same('copy', (api) => { const h = api.createHash('sm3').update('a'); const other = h.copy().update('b'); return [h.digest(), other.digest()] })
  })

  it('take Node\'s algorithm arguments, keys and options', () => {
    const args: unknown[] = [undefined, null, 5, {}, '']
    for (const algorithm of args) {
      same(`createHash ${String(algorithm)}`, (api) => api.createHash(algorithm as never))
      same(`createHmac ${String(algorithm)}`, (api) => api.createHmac(algorithm as never, 'k'))
    }
    const keys: unknown[] = ['', 'k', Buffer.alloc(200, 1), new ArrayBuffer(3), new SharedArrayBuffer(3), new Uint16Array(3), new DataView(new ArrayBuffer(3)), undefined, null, 5, {}, [1]]
    for (const [at, key] of keys.entries()) same(`key ${String(at)}`, (api) => api.createHmac('sha256', key as never).digest())
    for (const options of [undefined, null, 'hex', 5, { encoding: 'hex' }, { encoding: 'base64' }, { encoding: null }, { encoding: 'nope' }, { encoding: 5 }, { encoding: 'buffer' }]) {
      same(`options ${JSON.stringify(options)}`, (api) => api.createHmac('sha256', '6b', options as never).digest())
    }
    same('a secret KeyObject', (api) => api.createHmac('sha256', api.createSecretKey(Buffer.from('k'))).digest())
  })

  it('are Transform streams that digest what is written', async () => {
    const run = async (make: () => real.Hash, after = true): Promise<unknown[]> => await new Promise((resolve) => {
      const stream = make()
      const chunks: unknown[] = []
      stream.on('data', (chunk) => chunks.push(plain(chunk)))
      stream.on('end', () => { resolve(after ? [...chunks, plain(stream.digest())] : chunks) })
      stream.write('616263', 'hex')
      stream.write(Buffer.from('d'))
      stream.end('e')
    })
    expect(await run(() => shim.createHash('sha256'))).toEqual(await run(() => real.createHash('sha256')))
    // Node's Hmac answers a `digest()` after its stream ended with uninitialized bytes, so only the stream's chunk is compared.
    expect(await run(() => shim.createHmac('sha256', 'k') as unknown as real.Hash, false)).toEqual(await run(() => real.createHmac('sha256', 'k') as unknown as real.Hash, false))
    same('setEncoding', (api) => { const h = api.createHash('md5'); h.setEncoding('hex'); h.end('abc'); return h.read() as unknown })
  })

  it('are the classes by name, constructed with or without new, and named as Node names them', () => {
    same('shape', (api) => [
      api.createHash('md5') instanceof api.Hash, api.createHmac('md5', 'k') instanceof api.Hmac,
      api.createHash.name, api.createHmac.name, api.createHash.length, api.createHmac.length,
      api.createHash('md5').constructor.name, api.createHmac('md5', 'k').constructor.name,
      (api.Hash as unknown as (name: string) => unknown)('md5') instanceof api.Hash,
      (api.Hmac as unknown as (name: string, key: string) => unknown)('md5', 'k') instanceof api.Hmac
    ])
    for (const name of ['createHash', 'createHmac', 'Hash', 'Hmac', 'getHashes', 'pbkdf2', 'pbkdf2Sync', 'constants'] as const) {
      expect((named as Record<string, unknown>)[name], name).toBe((crypto as unknown as Record<string, unknown>)[name])
    }
  })
})

describe('pbkdf2', () => {
  const cases: unknown[][] = [
    ['p', 's', 1, 0, 'sha1'], ['p', 's', 1, 0, 'sm3'], ['', '', 1, 8, 'sha256'], [new ArrayBuffer(2), new DataView(new ArrayBuffer(2)), 2, 8, 'sha3-256'],
    [5, 's', 1, 8, 'sha1'], ['p', undefined, 1, 8, 'sha1'], ['p', 's', 0, 8, 'sha1'], ['p', 's', 1.5, 8, 'sha1'], ['p', 's', '1', 8, 'sha1'],
    ['p', 's', 2 ** 31, 8, 'sha1'], ['p', 's', 1, -1, 'sha1'], ['p', 's', 1, 8, undefined], ['p', 's', 1, 8, null], ['p', 's', 1, 8, 'nope'],
    ['p', 's', 1, 8, 'shake128'], ['p', 's', 1, 8, 'md4'], ['p', 's', 1, 8, 'md5-sha1'], [1, 2, 0, -1, 'nope'],
    ['p', 's', 3, 80, 'sha512'], ['p', 's', 3, 80, 'RSA-SHA384']
  ]

  it('gives Node\'s key or Node\'s error from pbkdf2Sync', () => {
    for (const args of cases) same(String(args), (api) => (api.pbkdf2Sync as (...all: unknown[]) => Buffer)(...args))
  })

  it('gives the callback, or throws, what Node\'s does', async () => {
    const run = async (api: Api, args: unknown[]): Promise<unknown> => await new Promise((resolve) => {
      let returned = false
      try {
        (api.pbkdf2 as (...all: unknown[]) => void)(...args, (error: Error | null, key?: Buffer) => {
          resolve(error === null ? { key: plain(key), returned } : { error: [error.name, error.message], returned })
        })
        returned = true
      } catch (error) {
        resolve({ threw: seen(() => { throw error }) })
      }
    })
    for (const args of cases) expect(await run(shim, args), String(args)).toEqual(await run(real, args))
    same('no callback', (api) => (api.pbkdf2 as (...all: unknown[]) => void)('p', 's', 1, 8, 'nope'))
    same('digest left out', (api) => (api.pbkdf2 as (...all: unknown[]) => void)('p', 's', 1, 8, () => {}))
  })
})

describe('getHashes and constants', () => {
  it('list what Node lists, a fresh array each call', () => {
    expect(shim.getHashes()).toEqual(real.getHashes())
    expect(shim.getHashes()).not.toBe(shim.getHashes())
  })

  it('hold every constant of Node\'s crypto, in its order, with its attributes', () => {
    const shape = (table: object): unknown[] => Object.getOwnPropertyNames(table).map((name) => {
      const { value, writable, enumerable, configurable, get } = Object.getOwnPropertyDescriptor(table, name) as PropertyDescriptor
      return [name, get === undefined ? value : (table as Record<string, unknown>)[name], writable, enumerable, configurable, typeof get]
    })
    expect(shape(shim.constants)).toEqual(shape(real.constants))
    expect(Object.getPrototypeOf(shim.constants)).toBeNull()
  })
})
