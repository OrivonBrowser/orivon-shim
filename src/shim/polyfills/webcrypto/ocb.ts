// AES in OCB3 (RFC 7253), which `@noble/ciphers` has not, over its AES block. A tag of 8, 12 or 16 bytes and a
// nonce of up to 15, as Node takes them.

import { unsafe } from '@noble/ciphers/aes.js'

const BLOCK = 16

function xor (into: Uint8Array, from: Uint8Array): Uint8Array {
  for (let at = 0; at < into.length; at++) into[at] = (into[at] as number) ^ (from[at] as number)
  return into
}

function double (block: Uint8Array): Uint8Array {
  const out = new Uint8Array(BLOCK)
  for (let at = 0; at < BLOCK; at++) out[at] = (((block[at] as number) << 1) | ((block[at + 1] ?? 0) >> 7)) & 0xff
  if (((block[0] as number) & 0x80) !== 0) out[15] = (out[15] as number) ^ 0x87
  return out
}

interface Cipher { readonly encipher: (block: Uint8Array) => Uint8Array, readonly decipher: (block: Uint8Array) => Uint8Array }

function aes (key: Uint8Array): Cipher {
  const forward = unsafe.expandKeyLE(key)
  const back = unsafe.expandKeyDecLE(key)
  return {
    encipher: (block) => unsafe.encryptBlock(forward, new Uint8Array(block)),
    decipher: (block) => unsafe.decryptBlock(back, new Uint8Array(block))
  }
}

/** One message, `decrypting` or not, fed in pieces of any size: OCB gives a block out as soon as it has the whole of it. */
export class Ocb {
  private readonly cipher: Cipher
  private readonly lStar: Uint8Array
  private readonly lDollar: Uint8Array
  private readonly table: Uint8Array[]
  private readonly offset = new Uint8Array(BLOCK)
  private readonly checksum = new Uint8Array(BLOCK)
  private readonly held = new Uint8Array(BLOCK)
  private kept = 0
  private index = 0
  private readonly aad: Uint8Array[] = []

  constructor (key: Uint8Array, nonce: Uint8Array, tagLength: number, private readonly decrypting: boolean) {
    this.cipher = aes(key)
    this.lStar = this.cipher.encipher(new Uint8Array(BLOCK))
    this.lDollar = double(this.lStar)
    this.table = [double(this.lDollar)]

    // The first offset, from the nonce.
    const full = new Uint8Array(BLOCK)
    full[0] = ((tagLength * 8) % 128) << 1
    full[BLOCK - 1 - nonce.length] = (full[BLOCK - 1 - nonce.length] as number) | 1
    full.set(nonce, BLOCK - nonce.length)
    const bottom = (full[15] as number) & 0x3f
    full[15] = (full[15] as number) & 0xc0
    const kTop = this.cipher.encipher(full)
    const stretch = new Uint8Array(24)
    stretch.set(kTop)
    for (let at = 0; at < 8; at++) stretch[BLOCK + at] = (kTop[at] as number) ^ (kTop[at + 1] as number)
    const skip = bottom >> 3
    const shift = bottom & 7
    for (let at = 0; at < BLOCK; at++) this.offset[at] = (((stretch[at + skip] as number) << shift) | ((stretch[at + skip + 1] as number) >> (8 - shift))) & 0xff
  }

  private l (index: number): Uint8Array {
    let zeros = 0
    while ((index & (1 << zeros)) === 0) zeros++
    while (this.table.length <= zeros) this.table.push(double(this.table[this.table.length - 1] as Uint8Array))
    return this.table[zeros] as Uint8Array
  }

  /** Associated data, in any number of pieces, at any time before the tag. */
  addAad (piece: Uint8Array): void {
    this.aad.push(piece.slice())
  }

  private block (input: Uint8Array, into: Uint8Array, at: number): void {
    if (!this.decrypting) xor(this.checksum, input)
    xor(this.offset, this.l(++this.index))
    const masked = xor(input, this.offset)
    const result = xor(this.decrypting ? this.cipher.decipher(masked) : this.cipher.encipher(masked), this.offset)
    if (this.decrypting) xor(this.checksum, result)
    into.set(result, at)
  }

  /** The whole blocks the data held so far and `data` make. */
  update (data: Uint8Array): Uint8Array {
    const out = new Uint8Array(Math.floor((this.kept + data.length) / BLOCK) * BLOCK)
    let from = 0
    for (let at = 0; at < out.length; at += BLOCK) {
      const taken = BLOCK - this.kept
      this.held.set(data.subarray(from, from + taken), this.kept)
      from += taken
      this.kept = 0
      this.block(this.held.slice(), out, at)
    }
    this.held.set(data.subarray(from), this.kept)
    this.kept += data.length - from
    return out
  }

  /** The bytes short of a block, and the whole tag, which the caller cuts to its length. Call once. */
  finish (): { out: Uint8Array, tag: Uint8Array } {
    const out = new Uint8Array(this.kept)
    if (this.kept > 0) {
      xor(this.offset, this.lStar)
      const pad = this.cipher.encipher(this.offset)
      const input = this.held.slice(0, this.kept)
      out.set(xor(input.slice(), pad.subarray(0, this.kept)))
      const padded = new Uint8Array(BLOCK)
      padded.set(this.decrypting ? out : input)
      padded[this.kept] = 0x80
      xor(this.checksum, padded)
    }
    const tag = xor(this.cipher.encipher(xor(xor(this.checksum.slice(), this.offset), this.lDollar)), this.hashAad())
    return { out, tag }
  }

  /** HASH(K, A). */
  private hashAad (): Uint8Array {
    const aad = new Uint8Array(this.aad.reduce((length, piece) => length + piece.length, 0))
    let at = 0
    for (const piece of this.aad) {
      aad.set(piece, at)
      at += piece.length
    }
    const sum = new Uint8Array(BLOCK)
    const offset = new Uint8Array(BLOCK)
    const whole = Math.floor(aad.length / BLOCK)
    for (let index = 1; index <= whole; index++) {
      xor(offset, this.l(index))
      xor(sum, this.cipher.encipher(xor(aad.slice((index - 1) * BLOCK, index * BLOCK), offset)))
    }
    if (aad.length % BLOCK !== 0) {
      xor(offset, this.lStar)
      const last = new Uint8Array(BLOCK)
      last.set(aad.subarray(whole * BLOCK))
      last[aad.length % BLOCK] = 0x80
      xor(sum, this.cipher.encipher(xor(last, offset)))
    }
    return sum
  }
}

/** A message in one piece. */
function ocb (key: Uint8Array, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array, tagLength: number, decrypting: boolean): { out: Uint8Array, tag: Uint8Array } {
  const message = new Ocb(key, nonce, tagLength, decrypting)
  message.addAad(aad)
  const blocks = message.update(data)
  const last = message.finish()
  const out = new Uint8Array(data.length)
  out.set(blocks)
  out.set(last.out, blocks.length)
  return { out, tag: last.tag.slice(0, tagLength) }
}

export function ocbEncrypt (key: Uint8Array, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array, tagLength: number): Uint8Array {
  const { out, tag } = ocb(key, nonce, data, aad, tagLength, false)
  const joined = new Uint8Array(out.length + tag.length)
  joined.set(out)
  joined.set(tag, out.length)
  return joined
}

/** The plaintext, or `undefined` when the tag does not match. */
export function ocbDecrypt (key: Uint8Array, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array, tagLength: number): Uint8Array | undefined {
  const given = data.subarray(data.length - tagLength)
  const { out, tag } = ocb(key, nonce, data.subarray(0, data.length - tagLength), aad, tagLength, true)
  let difference = 0
  for (let at = 0; at < tagLength; at++) difference |= (tag[at] as number) ^ (given[at] as number)
  return difference === 0 ? out : undefined
}
