// MD5-SHA1, the digest of TLS 1.0 and 1.1 that Node's `createHash('md5-sha1')` answers: MD5 of the data followed by
// SHA-1 of the data, 36 bytes. Both work on blocks of 64 bytes, so HMAC and PBKDF2 take it as one hash of that block
// size, as OpenSSL does. It has the shape `@noble/hashes` gives a hash.

import { md5, sha1 } from '@noble/hashes/legacy.js'
import { createHasher, type Hash } from '@noble/hashes/utils.js'

class Md5Sha1 implements Hash<Md5Sha1> {
  readonly blockLen = 64
  readonly outputLen = 36
  readonly canXOF = false
  private readonly first = md5.create()
  private readonly second = sha1.create()

  update (data: Uint8Array): this {
    this.first.update(data)
    this.second.update(data)
    return this
  }

  digestInto (out: Uint8Array): void {
    this.first.digestInto(out.subarray(0, 16))
    this.second.digestInto(out.subarray(16, 36))
  }

  digest (): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(36)
    this.digestInto(out)
    this.destroy()
    return out
  }

  destroy (): void {
    this.first.destroy()
    this.second.destroy()
  }

  _cloneInto (to?: Md5Sha1): Md5Sha1 {
    to ??= new Md5Sha1()
    this.first._cloneInto(to.first)
    this.second._cloneInto(to.second)
    return to
  }

  clone (): Md5Sha1 {
    return this._cloneInto()
  }
}

export const md5sha1 = createHasher(() => new Md5Sha1())
