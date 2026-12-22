// ChaCha20, ChaCha20-Poly1305, AES-CCM, AES-OCB and AES key wrap (every other cipher: crypto-ciphers-all.test.ts), held to Node's own crypto: each case runs on both and
// must give the same bytes, or the same class, code and message. Data arrives in odd pieces, both directions.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'
import { ABSENT_HERE } from './support/absent-ciphers.js'

type Api = typeof nodeCrypto
const shim = page as unknown as Api

/** Bytes that are the same at every call and differ by `seed`. */
const bytes = (length: number, seed = 1): Buffer => Buffer.from(Array.from({ length }, (_, at) => (at * 31 + seed * 17) & 0xff))

type Options = Record<string, unknown> | undefined
const cipher = (api: Api, name: string, key: number, iv: number, options?: Options): any => api.createCipheriv(name, bytes(key), bytes(iv, 2), options as never)
const decipher = (api: Api, name: string, key: number, iv: number, options?: Options): any => api.createDecipheriv(name, bytes(key), bytes(iv, 2), options as never)

function show (value: unknown): string {
  if (value instanceof Uint8Array) return `${String(value.length)}:${Buffer.from(value).toString('hex')}`
  if (Array.isArray(value)) return value.map(show).join(' ')
  return typeof value === 'object' && value !== null ? 'object' : JSON.stringify(value) ?? 'undefined'
}
function outcome (call: () => unknown): string {
  try {
    return `returns ${show(call())}`
  } catch (error) {
    const { code, message, name } = error as Error & { code?: string }
    // Node's internal assertion adds a paragraph about reporting a bug after its first line.
    return `throws ${name} ${String(code)} ${message.split('\n')[0]!}`
  }
}
const same = (run: (api: Api) => unknown): void => { expect(outcome(() => run(shim))).toBe(outcome(() => run(nodeCrypto))) }

const PIECES = [0, 1, 15, 16, 17, 33, 64, 65, 3, 200]
/** `data` through `update` in pieces of odd sizes, then `final`: what each call gave, so the chunking is held too. */
function fed (stream: any, data: Buffer): Buffer[] {
  const out: Buffer[] = []
  for (let at = 0, index = 0; at < data.length; index++) {
    const size = PIECES[index % PIECES.length]!
    out.push(stream.update(data.subarray(at, at + size)))
    at += size
  }
  out.push(stream.final())
  return out
}

interface Aead { name: string, key: number, iv: number, options: Options }
const AEADS: Aead[] = [
  ...[undefined, { authTagLength: 1 }, { authTagLength: 12 }].map((options) => ({ name: 'chacha20-poly1305', key: 32, iv: 12, options })),
  ...[1, 8, 16].map((authTagLength) => ({ name: 'aes-128-ocb', key: 16, iv: 12, options: { authTagLength } })),
  { name: 'aes-192-ocb', key: 24, iv: 1, options: { authTagLength: 16 } },
  { name: 'aes-256-ocb', key: 32, iv: 15, options: { authTagLength: 16 } }
]

describe.each(AEADS)('$name with $iv bytes of IV and $options', ({ name, key, iv, options }) => {
  it.each([[0, 0], [1, 7], [63, 16], [64, 17], [500, 40]])('%s bytes of data and %s of associated data, both directions', (length, aadLength) => {
    const data = bytes(length, 3)
    const aad = bytes(aadLength, 4)
    const seal = (api: Api): { out: Buffer[], tag: Buffer } => {
      const stream = cipher(api, name, key, iv, options)
      if (aadLength > 0) stream.setAAD(aad)
      const out = fed(stream, data)
      return { out, tag: stream.getAuthTag() }
    }
    const nodes = seal(nodeCrypto)
    const mine = seal(shim)
    expect(mine.out.map(show)).toEqual(nodes.out.map(show))
    expect(show(mine.tag)).toBe(show(nodes.tag))
    const open = (api: Api, tag: Buffer): unknown => {
      const stream = decipher(api, name, key, iv, options)
      stream.setAuthTag(tag)
      if (aadLength > 0) stream.setAAD(aad)
      return fed(stream, Buffer.concat(nodes.out))
    }
    same((api) => open(api, nodes.tag))
    const wrong = Buffer.from(nodes.tag)
    wrong[0]! ^= 1
    same((api) => open(api, wrong))
  })
})

describe('chacha20', () => {
  it.each([0, 1, 63, 64, 65, 400])('%s bytes', (length) => { same((api) => fed(cipher(api, 'chacha20', 32, 16), bytes(length, 5))) })

  it.each(['ffffffff0000000000000000000000ff', 'feffffffffffffff0202020202020202', 'ffffffffffffffff0202020202020202'])('a counter that passes 2^32: %s', (iv) => {
    const data = Buffer.alloc(300)
    same((api) => { const stream = api.createCipheriv('chacha20', bytes(32), Buffer.from(iv, 'hex')); return [stream.update(data.subarray(0, 70)), stream.update(data.subarray(70))] })
  })
})

describe('AES-CCM', () => {
  const seal = (api: Api, bits: number, iv: number, tag: number, data: Buffer, aad: Buffer | undefined): { out: Buffer[], tag: Buffer } => {
    const stream = cipher(api, `aes-${String(bits)}-ccm`, bits / 8, iv, { authTagLength: tag })
    if (aad !== undefined) stream.setAAD(aad, { plaintextLength: data.length })
    const out = [stream.update(data), stream.final()]
    return { out, tag: stream.getAuthTag() }
  }

  it.each([
    [128, 7, 4, 0, 0], [128, 12, 16, 33, 0], [192, 13, 8, 1, 20], [256, 8, 12, 1000, 1], [128, 12, 10, 16, 70000]
  ])('AES-%s, %s bytes of IV, a tag of %s, %s bytes of data and %s of associated data', (bits, iv, tagLength, length, aadLength) => {
    const data = bytes(length, 6)
    const aad = aadLength === 0 ? undefined : bytes(aadLength, 7)
    const nodes = seal(nodeCrypto, bits, iv, tagLength, data, aad)
    const mine = seal(shim, bits, iv, tagLength, data, aad)
    expect([...mine.out, mine.tag].map(show)).toEqual([...nodes.out, nodes.tag].map(show))
    const open = (api: Api, tag: Buffer): unknown => {
      const stream = decipher(api, `aes-${String(bits)}-ccm`, bits / 8, iv, { authTagLength: tagLength })
      stream.setAuthTag(tag)
      if (aad !== undefined) stream.setAAD(aad, { plaintextLength: data.length })
      return [stream.update(Buffer.concat(nodes.out)), outcome(() => stream.final())]
    }
    same((api) => open(api, nodes.tag))
    const wrong = Buffer.from(nodes.tag)
    wrong[0]! ^= 1
    same((api) => open(api, wrong))
  })

  const sixteen = { authTagLength: 16 }
  const enc = (api: Api, options: Options = sixteen): any => cipher(api, 'aes-128-ccm', 16, 12, options)
  const dec = (api: Api): any => decipher(api, 'aes-128-ccm', 16, 12, sixteen)
  it.each([
    ['a second update', (api: Api) => { const s = enc(api); s.update(bytes(2)); return s.update(bytes(2)) }],
    ['final with no update', (api: Api) => enc(api).final()],
    ['an empty update', (api: Api) => { const s = enc(api); s.update(bytes(0)); s.final(); return s.getAuthTag() }],
    ['associated data with no length', (api: Api) => enc(api).setAAD(bytes(2))],
    ['a length that is not the data\'s', (api: Api) => { const s = enc(api); s.setAAD(bytes(2), { plaintextLength: 5 }); return s.update(bytes(2)) }],
    ['the last associated data wins', (api: Api) => { const s = enc(api); s.setAAD(bytes(3), { plaintextLength: 1 }); s.setAAD(bytes(5), { plaintextLength: 1 }); s.update(bytes(1)); s.final(); return s.getAuthTag() }],
    ['more than a nonce of 13 bytes leaves room for', (api: Api) => cipher(api, 'aes-128-ccm', 16, 13, sixteen).update(bytes(65536))],
    ['a declared length too large', (api: Api) => cipher(api, 'aes-128-ccm', 16, 13, sixteen).setAAD(bytes(1), { plaintextLength: 65536 })],
    ['a negative length', (api: Api) => enc(api).setAAD(bytes(1), { plaintextLength: -1 })],
    ['decrypting with no tag', (api: Api) => { const s = dec(api); return [s.update(bytes(2)), s.final()] }],
    ['a tag given after the data', (api: Api) => { const s = dec(api); s.update(bytes(2)); s.setAuthTag(bytes(16)); return s.final() }],
    ['a tag of another length', (api: Api) => dec(api).setAuthTag(bytes(8))]
  ] as const)('%s', (_name, run) => { same(run) })
})

describe('AES key wrap', () => {
  it.each(['aes128-wrap', 'aes-192-wrap', 'id-aes256-wrap', 'aes128-wrap-pad', 'id-aes192-wrap-pad', 'aes-256-wrap-pad'])('%s wraps and unwraps every length as Node does', (name) => {
    const padded = name.endsWith('pad')
    const key = Number(/aes-?(\d+)/.exec(name)![1]) / 8
    const iv = padded ? 4 : 8
    for (const length of [0, 1, 7, 8, 9, 15, 16, 17, 24, 32, 40, 100]) {
      const data = bytes(length, 8)
      same((api) => cipher(api, name, key, iv).update(data))
      same((api) => decipher(api, name, key, iv).update(data))
      let wrapped: Buffer
      try { wrapped = cipher(nodeCrypto, name, key, iv).update(data) } catch { continue }
      same((api) => { const s = decipher(api, name, key, iv); return [s.update(wrapped), s.final()] })
      if (wrapped.length === 0) continue
      const wrong = Buffer.from(wrapped)
      wrong[wrong.length - 1]! ^= 1
      same((api) => decipher(api, name, key, iv).update(wrong))
    }
    same((api) => { const s = cipher(api, name, key, iv); return [s.update(bytes(16)), s.update(bytes(32)), s.final()] })
  })
})

describe('the arguments and the states, as Node\'s', () => {
  const NAMES: Array<[string, number, number]> = [
    ['chacha20', 32, 16], ['chacha20-poly1305', 32, 12], ['aes-128-ccm', 16, 12], ['aes-128-ocb', 16, 12], ['aes128-wrap', 16, 8], ['aes128-wrap-pad', 16, 4]
  ]
  const tagged = { authTagLength: 16 }

  it.each(NAMES)('%s: key, IV and tag length', (name, key, iv) => {
    for (const [k, i, options] of [
      [key - 1, iv, tagged], [key + 8, iv, tagged], [key, 0, tagged], [key, 6, tagged], [key, 17, tagged], [key, iv, undefined], [key, iv, { authTagLength: 0 }],
      [key, iv, { authTagLength: 3 }], [key, iv, { authTagLength: 5 }], [key, iv, { authTagLength: 17 }], [key, iv, { authTagLength: '16' }]
    ] as Array<[number, number, Options]>) same((api) => cipher(api, name, k, i, options))
    same((api) => api.createCipheriv(name, bytes(key), null, tagged as never))
    same((api) => api.createCipheriv(name, 5 as never, bytes(iv), tagged as never))
    same((api) => api.createCipheriv(name, bytes(key), 5 as never, tagged as never))
    same((api) => api.createCipheriv(name.toUpperCase(), bytes(key), bytes(iv), tagged as never))
  })

  it.each(NAMES)('%s: the calls out of their order', (name, key, iv) => {
    const enc = (api: Api): any => cipher(api, name, key, iv, tagged)
    const dec = (api: Api): any => decipher(api, name, key, iv, tagged)
    const data = bytes(16)
    same((api) => enc(api).getAuthTag())
    same((api) => enc(api).setAAD(data, { plaintextLength: 16 }) && 'taken')
    same((api) => dec(api).setAuthTag(bytes(16)) && 'taken')
    same((api) => { const s = dec(api); s.setAuthTag(bytes(16)); s.setAuthTag(bytes(16)); return 'taken' })
    same((api) => { const s = enc(api); s.update(data); s.final(); return s.update(data) })
    same((api) => { const s = enc(api); s.update(data); s.final(); return s.final() })
    same((api) => { const s = enc(api); s.update(data); s.final(); return s.setAAD(data) })
    same((api) => enc(api).update(5 as never))
    same((api) => enc(api).update('abc', 'hex'))
    same((api) => enc(api).setAAD(5 as never))
    same((api) => dec(api).setAuthTag(5 as never))
    same((api) => enc(api).setAutoPadding(false) && 'taken')
  })

  it('takes strings in and gives strings out, one encoding to a cipher', () => {
    const made = (api: Api): any => cipher(api, 'chacha20', 32, 16)
    same((api) => { const s = made(api); return [s.update('hello', 'utf8', 'base64'), s.update('aGVsbG8=', 'base64', 'base64'), s.final('base64')] })
    same((api) => { const s = made(api); s.update('a', 'utf8', 'hex'); return s.update('a', 'utf8', 'base64') })
    same((api) => made(api).update('a', 'utf8', 'nope' as never))
  })

  it('is a stream', async () => {
    const through = async (api: Api, decrypting: boolean, input: Buffer, tag?: Buffer): Promise<string> => await new Promise((resolve) => {
      const stream = (decrypting ? decipher : cipher)(api, 'chacha20-poly1305', 32, 12)
      if (tag !== undefined) stream.setAuthTag(tag)
      const out: Buffer[] = []
      stream.on('data', (chunk: Buffer) => out.push(chunk))
      stream.on('error', (error: Error) => resolve(error.message))
      stream.on('end', () => resolve(Buffer.concat(out).toString('hex')))
      stream.write(input)
      stream.end('tail')
    })
    expect(await through(shim, false, bytes(100))).toBe(await through(nodeCrypto, false, bytes(100)))
    expect(await through(shim, true, bytes(100), bytes(16))).toBe(await through(nodeCrypto, true, bytes(100), bytes(16)))
  })

  it('takes a secret KeyObject, and Cipheriv builds the same', () => {
    same((api) => api.createCipheriv('chacha20', api.createSecretKey(bytes(32)), bytes(16)).update(bytes(40)))
    same((api) => (api as unknown as { Cipheriv: Api['createCipheriv'] }).Cipheriv('chacha20', bytes(32), bytes(16)).update(bytes(40)))
  })

  it.each(['chacha20', 'chacha20-poly1305', 'aes-128-ccm', 'id-aes192-ccm', 'aes-256-ocb', 'aes-128-wrap', 'id-aes256-wrap-pad'])('getCipherInfo(%s), by name and number, with sizes', (name) => {
    const infos = (api: Api): unknown => {
      const info = api.getCipherInfo(name)!
      return JSON.stringify([info, api.getCipherInfo(info.nid), api.getCipherInfo(name, { ivLength: 7 }), api.getCipherInfo(name, { ivLength: 14 }), api.getCipherInfo(name, { keyLength: 16 })])
    }
    same(infos)
  })
})

describe('getCiphers', () => {
  it('lists names of Node\'s only, in Node\'s order, and every one of them encrypts to Node\'s bytes', () => {
    const served = shim.getCiphers().filter((name) => !ABSENT_HERE.includes(name))
    expect(served).toEqual(nodeCrypto.getCiphers().filter((name) => served.includes(name)))
    for (const name of served) {
      const info = nodeCrypto.getCipherInfo(name)!
      const iv = info.ivLength ?? 0
      const options = info.mode === 'ccm' || info.mode === 'ocb' ? { authTagLength: 16 } : undefined
      // The key wrap of triple DES draws its own vector, so its output differs at each call (crypto-ciphers-all.test.ts opens it).
      if (/3-?wrap|3DESwrap/.test(name)) continue
      const sealed = (api: Api): unknown => { const stream = cipher(api, name, info.keyLength, iv, options); return Buffer.concat([stream.update(bytes(32, 9)), stream.final()]) }
      expect(`${name} ${outcome(() => sealed(shim))}`).toBe(`${name} ${outcome(() => sealed(nodeCrypto))}`)
      expect(shim.getCipherInfo(name)).toEqual(info)
    }
  })
})
