// HMAC and the derivations of the key engine against Node's own answers.

import * as node from 'node:crypto'
import { expect, it } from 'vitest'
import { argon2Derive, HmacContext, hkdfDerive, pbkdf2Derive, scryptDerive } from '../keys-mac.js'

const hex = (bytes: ArrayBuffer | Uint8Array): string => Buffer.from(bytes as Uint8Array).toString('hex')
const bytes = (length: number, start = 0): Uint8Array<ArrayBuffer> => Uint8Array.from({ length }, (_, at) => (at + start) & 0xff)

it.each(['sha1', 'sha224', 'sha256', 'sha384', 'sha512', 'sha512-224', 'sha512-256', 'sha3-256', 'sha3-512', 'md5', 'ripemd160', 'sm3', 'blake2b512', 'blake2s256', 'md5-sha1'])(
  'MACs with %s as Node does, with an empty key, a long one, and data in pieces', (digest) => {
    for (const key of [bytes(0), bytes(32), bytes(200)]) {
      const mac = HmacContext.create(digest, key)
      mac.update(bytes(10))
      mac.update(bytes(0))
      mac.update(bytes(70_000, 3))
      expect(hex(mac.digest())).toBe(node.createHmac(digest, key).update(bytes(10)).update(bytes(70_000, 3)).digest('hex'))
    }
  })

it('derives what Node derives, from empty inputs too', () => {
  for (const [password, salt] of [[bytes(0), bytes(0)], [bytes(8), bytes(16)]] as const) {
    expect(hex(pbkdf2Derive('sha256', password, salt, 3, 40))).toBe(hex(node.pbkdf2Sync(password, salt, 3, 40, 'sha256')))
    expect(hex(hkdfDerive('sha256', password, salt, bytes(4), 42))).toBe(hex(node.hkdfSync('sha256', password, salt, bytes(4), 42)))
    expect(hex(scryptDerive(password, salt, 1024, 8, 2, 64))).toBe(hex(node.scryptSync(password, salt, 64, { N: 1024, p: 2 })))
  }
  const input = { message: bytes(0), nonce: bytes(16), secret: bytes(0), associatedData: bytes(3), parallelism: 4, memory: 64, passes: 3, tagLength: 32 }
  for (const type of ['argon2d', 'argon2i', 'argon2id'] as const) {
    expect(hex(argon2Derive(type, input))).toBe(hex(node.argon2Sync(type, input)))
  }
})
