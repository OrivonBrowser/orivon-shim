// Every name of Node's `getCiphers()` beside Node: random keys, nonces and piece sizes, both ways, a wrong tag, a wrong
// key, wrong lengths, padding on and off. Node's own crypto is the measure for each byte, each chunk and each error.

import * as nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as page from '../crypto.js'

type Api = typeof nodeCrypto
const shim = page as unknown as Api

/** A fixed sequence, so a failure can be run again. */
let state = 0x9e3779b9
const random = (): number => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; return (state >>>= 0) }
const bytes = (length: number): Buffer => Buffer.from(Array.from({ length }, () => random() & 0xff))

function show (value: unknown): string {
  if (value instanceof Uint8Array) return `${String(value.length)}:${Buffer.from(value).toString('hex')}`
  if (Array.isArray(value)) return value.map(show).join(' ')
  return JSON.stringify(value) ?? 'undefined'
}
function outcome (call: () => unknown): string {
  try {
    return `returns ${show(call())}`
  } catch (error) {
    const { code, message, name, library, reason } = error as Error & { code?: string, library?: string, reason?: string }
    return `throws ${name} ${String(code)} ${String(library)} ${String(reason)} ${message.split('\n')[0]!}`
  }
}

interface Shape { name: string, mode: string, key: number, iv: number, tag: number | undefined }
const shapeOf = (name: string): Shape => {
  const info = nodeCrypto.getCipherInfo(name)!
  const authenticated = ['gcm', 'ccm', 'ocb'].includes(info.mode) || name === 'chacha20-poly1305'
  return { name, mode: info.mode, key: info.keyLength, iv: info.ivLength ?? 0, tag: authenticated ? 16 : undefined }
}

const make = (api: Api, shape: Shape, key: Buffer, iv: Buffer | null, decrypting: boolean, options: Record<string, unknown> = {}): any => {
  const all = { ...(shape.tag === undefined ? {} : { authTagLength: shape.tag }), ...options }
  return (decrypting ? api.createDecipheriv : api.createCipheriv)(shape.name, key, shape.iv === 0 && iv?.length === 0 ? null : iv, all as never)
}

/** Every call's result or error, in order, so chunking and the point of failure are held. */
function run (api: Api, shape: Shape, key: Buffer, iv: Buffer, decrypting: boolean, pieces: Buffer[], extra: { aad?: Buffer | undefined, tag?: Buffer | undefined, padding?: boolean | undefined }): string {
  let stream: any
  try { stream = make(api, shape, key, iv, decrypting) } catch (error) { return outcome(() => { throw error }) }
  const log: string[] = []
  if (extra.padding !== undefined) log.push(outcome(() => { stream.setAutoPadding(extra.padding); return 'set' }))
  if (extra.tag !== undefined) log.push(outcome(() => { stream.setAuthTag(extra.tag); return 'set' }))
  if (extra.aad !== undefined) log.push(outcome(() => { stream.setAAD(extra.aad, { plaintextLength: pieces.reduce((n, piece) => n + piece.length, 0) }); return 'set' }))
  for (const piece of pieces) log.push(outcome(() => stream.update(piece)))
  log.push(outcome(() => stream.final()))
  if (!decrypting && shape.tag !== undefined) log.push(outcome(() => stream.getAuthTag()))
  return log.join('\n')
}

const NAMES = nodeCrypto.getCiphers()
/** Triple DES's key wrap draws a vector of its own, so two encryptions never give the same bytes. */
const randomised = (name: string): boolean => /des3-wrap|3DESwrap/i.test(name)

/** The sizes of the pieces one message goes through in: whole blocks for the ciphers that take nothing else. */
function sizes (shape: Shape): number[][] {
  if (shape.mode === 'ccm' || shape.mode === 'wrap') return [[0], [8], [16], [24], [40], [5], [100]]
  if (/hmac|xts/.test(shape.name)) return [[16], [32, 16], [48, 64, 16], [0], [20], [1]]
  return [[0], [1], [15, 1, 16], [17, 33, 5], [7, 8, 9, 100], [64, 64], [300, 4096]]
}

describe.each(NAMES)('%s', (name) => {
  const shape = shapeOf(name)

  it('encrypts and decrypts in any pieces as Node does, and fails as Node does', () => {
    for (const size of sizes(shape)) {
      const key = bytes(shape.key)
      const iv = bytes(shape.iv)
      const pieces = size.map((length) => bytes(length))
      const aad = shape.tag === undefined ? undefined : bytes(random() % 20)
      const label = `${name} ${size.join(',')}`
      const sealed = run(nodeCrypto, shape, key, iv, false, pieces, { aad })
      if (!randomised(name)) expect(run(shim, shape, key, iv, false, pieces, { aad }), label).toBe(sealed)

      let message: Buffer[]
      let tag: Buffer | undefined
      try {
        const stream = make(nodeCrypto, shape, key, iv, false)
        if (aad !== undefined) stream.setAAD(aad, { plaintextLength: pieces.reduce((n, piece) => n + piece.length, 0) })
        const out: Buffer[] = pieces.map((piece) => stream.update(piece))
        out.push(stream.final())
        message = out.filter((piece) => piece.length > 0)
        if (message.length === 0) message = [Buffer.alloc(0)]
        tag = shape.tag === undefined ? undefined : stream.getAuthTag()
      } catch { continue }

      const whole = Buffer.concat(message)
      const cut = shape.mode === 'wrap' || shape.mode === 'ccm' || /xts|hmac/.test(name) ? [whole] : [whole.subarray(0, 5), whole.subarray(5, 37), whole.subarray(37)]
      const both = (input: Buffer[], under: Buffer, extra: { tag?: Buffer | undefined, padding?: boolean | undefined }, what: string): void => {
        expect(run(shim, shape, under, iv, true, input, { aad, ...extra }), `${label} ${what}`).toBe(run(nodeCrypto, shape, under, iv, true, input, { aad, ...extra }))
      }
      both(cut, key, { tag }, 'opens')
      both(cut, bytes(shape.key), { tag }, 'wrong key')
      const damaged = Buffer.from(whole)
      if (damaged.length > 0) {
        damaged[damaged.length - 1]! ^= 1
        both([damaged], key, { tag }, 'damaged')
      }
      if (tag !== undefined) {
        const wrong = Buffer.from(tag)
        wrong[3]! ^= 0x10
        both(cut, key, { tag: wrong }, 'wrong tag')
        both(cut, key, {}, 'no tag')
      }
    }
  })

  it('takes padding off as Node does', () => {
    for (const length of [16, 32, 13]) {
      const key = bytes(shape.key)
      const iv = bytes(shape.iv)
      const pieces = [bytes(length)]
      for (const decrypting of [false, true]) {
        if (randomised(name)) continue
        expect(run(shim, shape, key, iv, decrypting, pieces, { padding: false }), `${name} ${String(length)}`).toBe(run(nodeCrypto, shape, key, iv, decrypting, pieces, { padding: false }))
      }
    }
  })

  it('refuses a key, a vector or a tag length of the wrong size as Node does', () => {
    const options = shape.tag === undefined ? {} : { authTagLength: 16 }
    const attempts: Array<[number, number | null, Record<string, unknown>]> = [
      [shape.key - 1, shape.iv, options], [shape.key + 1, shape.iv, options], [0, shape.iv, options], [shape.key, shape.iv + 1, options],
      [shape.key, Math.max(shape.iv - 1, 0), options], [shape.key, 0, options], [shape.key, null, options], [shape.key, 17, options], [shape.key, shape.iv, {}],
      ...[0, 1, 3, 4, 5, 8, 12, 13, 15, 17].map((authTagLength): [number, number, Record<string, unknown>] => [shape.key, shape.iv, { authTagLength }])
    ]
    for (const [key, iv, given] of attempts) {
      const attempt = (api: Api): unknown => {
        const stream = (api.createCipheriv as any)(shape.name, Buffer.alloc(key, 7), iv === null ? null : Buffer.alloc(iv, 9), given)
        if (randomised(name)) return 'made'
        const out: Buffer[] = [stream.update(Buffer.alloc(32, 1)), stream.final()]
        return [...out, ...(shape.tag === undefined ? [] : [stream.getAuthTag()])]
      }
      // An all-equal key is refused by XTS and weak for nothing else.
      expect(outcome(() => attempt(shim)), `${name} key ${String(key)} iv ${String(iv)} ${JSON.stringify(given)}`).toBe(outcome(() => attempt(nodeCrypto)))
    }
  })
})

describe('triple DES key wrap', () => {
  it.each(['des3-wrap', 'id-smime-alg-CMS3DESwrap'])('%s wraps what Node unwraps, and unwraps what Node wrapped', (name) => {
    const key = bytes(24)
    for (const length of [8, 16, 24, 40]) {
      const data = bytes(length)
      const through = (api: Api, decrypting: boolean, input: Buffer): Buffer => {
        const stream = (decrypting ? api.createDecipheriv : api.createCipheriv)(name, key, null)
        return Buffer.concat([stream.update(input), stream.final()])
      }
      expect(through(nodeCrypto, true, through(shim, false, data))).toEqual(data)
      expect(through(shim, true, through(nodeCrypto, false, data))).toEqual(data)
    }
  })
})

describe('names and authentication the list does not show', () => {
  it.each(['AES-128-CBC', 'Aes128', '2.16.840.1.101.3.4.1.2', '2.16.840.1.101.3.4.1.6', 'des-ede-ecb', 'bf', 'bf-cbc', 'rc4', 'des', 'des-cbc', 'des-ecb', 'cast5-cbc',
    'aes-128-cbc-cts', 'aes-128-siv', 'aes-128-wrap-inv', 'null', 'sha256', 'camellia-128-gcm', 'nope'])('%s', (name) => {
    for (const [key, iv] of [[16, 16], [16, 12], [24, 8], [8, 8], [8, 0], [16, 8], [16, 0]] as const) {
      const attempt = (api: Api): unknown => {
        const stream = (api.createCipheriv as any)(name, Buffer.alloc(key, 1), iv === 0 ? null : Buffer.alloc(iv, 2), { authTagLength: 16 })
        return [stream.update(Buffer.alloc(32, 3)), stream.final()]
      }
      expect(outcome(() => attempt(shim)), `${name} ${String(key)} ${String(iv)}`).toBe(outcome(() => attempt(nodeCrypto)))
    }
  })

  it('refuses associated data after the message, and tag calls a mode has not', () => {
    for (const [name, key, iv] of [['chacha20-poly1305', 32, 12], ['aes-128-gcm', 16, 12], ['aes-128-ocb', 16, 12], ['aes-128-ccm', 16, 12], ['aes-128-cbc', 16, 16], ['aria-128-gcm', 16, 12]] as const) {
      const attempt = (api: Api): unknown => {
        const stream = (api.createCipheriv as any)(name, Buffer.alloc(key, 1), Buffer.alloc(iv, 2), { authTagLength: 16 })
        stream.update(Buffer.alloc(16))
        return [outcome(() => { stream.setAAD(Buffer.alloc(3), { plaintextLength: 16 }); return 'set' }), outcome(() => stream.getAuthTag())]
      }
      expect(outcome(() => attempt(shim)), name).toBe(outcome(() => attempt(nodeCrypto)))
    }
  })

  it('takes GCM with a nonce of any length, and with a tag as short as authTagLength says', () => {
    for (const iv of [1, 8, 12, 16, 60]) {
      for (const authTagLength of [undefined, 4, 8, 12, 16]) {
        const attempt = (api: Api): unknown => {
          const stream = (api.createCipheriv as any)('aes-256-gcm', Buffer.alloc(32, 1), Buffer.alloc(iv, 2), { authTagLength })
          return [stream.update(Buffer.alloc(33, 3)), stream.final(), stream.getAuthTag()]
        }
        expect(outcome(() => attempt(shim)), `${String(iv)} ${String(authTagLength)}`).toBe(outcome(() => attempt(nodeCrypto)))
      }
    }
  })
})
