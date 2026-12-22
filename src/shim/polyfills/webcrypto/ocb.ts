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

/** The offsets and the checksum of one message, `decrypting` or not. */
function ocb (key: Uint8Array, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array, tagLength: number, decrypting: boolean): { out: Uint8Array, tag: Uint8Array } {
  const cipher = aes(key)
  const lStar = cipher.encipher(new Uint8Array(BLOCK))
  const lDollar = double(lStar)
  const table: Uint8Array[] = [double(lDollar)]
  const l = (index: number): Uint8Array => {
    let zeros = 0
    while ((index & (1 << zeros)) === 0) zeros++
    while (table.length <= zeros) table.push(double(table[table.length - 1] as Uint8Array))
    return table[zeros] as Uint8Array
  }

  // HASH(K, A).
  const sum = new Uint8Array(BLOCK)
  const hashOffset = new Uint8Array(BLOCK)
  const whole = Math.floor(aad.length / BLOCK)
  for (let index = 1; index <= whole; index++) {
    xor(hashOffset, l(index))
    xor(sum, cipher.encipher(xor(aad.slice((index - 1) * BLOCK, index * BLOCK), hashOffset)))
  }
  if (aad.length % BLOCK !== 0) {
    xor(hashOffset, lStar)
    const last = new Uint8Array(BLOCK)
    last.set(aad.subarray(whole * BLOCK))
    last[aad.length % BLOCK] = 0x80
    xor(sum, cipher.encipher(xor(last, hashOffset)))
  }

  // The first offset, from the nonce.
  const full = new Uint8Array(BLOCK)
  full[0] = ((tagLength * 8) % 128) << 1
  full[BLOCK - 1 - nonce.length] = (full[BLOCK - 1 - nonce.length] as number) | 1
  full.set(nonce, BLOCK - nonce.length)
  const bottom = (full[15] as number) & 0x3f
  full[15] = (full[15] as number) & 0xc0
  const kTop = cipher.encipher(full)
  const stretch = new Uint8Array(24)
  stretch.set(kTop)
  for (let at = 0; at < 8; at++) stretch[BLOCK + at] = (kTop[at] as number) ^ (kTop[at + 1] as number)
  const offset = new Uint8Array(BLOCK)
  const skip = bottom >> 3
  const shift = bottom & 7
  for (let at = 0; at < BLOCK; at++) offset[at] = (((stretch[at + skip] as number) << shift) | ((stretch[at + skip + 1] as number) >> (8 - shift))) & 0xff

  const out = new Uint8Array(data.length)
  const checksum = new Uint8Array(BLOCK)
  const blocks = Math.floor(data.length / BLOCK)
  for (let index = 1; index <= blocks; index++) {
    const input = data.slice((index - 1) * BLOCK, index * BLOCK)
    if (!decrypting) xor(checksum, input)
    xor(offset, l(index))
    const masked = xor(input, offset)
    const result = xor(decrypting ? cipher.decipher(masked) : cipher.encipher(masked), offset)
    if (decrypting) xor(checksum, result)
    out.set(result, (index - 1) * BLOCK)
  }
  const rest = data.length - blocks * BLOCK
  if (rest > 0) {
    xor(offset, lStar)
    const pad = cipher.encipher(offset)
    const tail = xor(data.slice(blocks * BLOCK), pad.subarray(0, rest))
    out.set(tail, blocks * BLOCK)
    const padded = new Uint8Array(BLOCK)
    padded.set(decrypting ? tail : data.subarray(blocks * BLOCK))
    padded[rest] = 0x80
    xor(checksum, padded)
  }
  const tag = xor(cipher.encipher(xor(xor(checksum, offset), lDollar)), sum)
  return { out, tag: tag.slice(0, tagLength) }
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
