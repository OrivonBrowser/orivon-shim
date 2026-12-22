// The ciphers `crypto-browserify` has not: ChaCha20, ChaCha20-Poly1305, AES-CCM, AES-OCB and AES key wrap, over
// `@noble/ciphers`. Each is an engine that takes data as OpenSSL's cipher does: what comes out of `update` and `final`,
// what a tag is checked at, and what fails. crypto-ciphers.ts does Node's argument checks and the stream around them.

import { cbc, ctr, unsafe } from '@noble/ciphers/aes.js'
import { chacha20 } from '@noble/ciphers/chacha.js'
import { poly1305 } from '@noble/ciphers/_poly1305.js'
import { codedError } from '../node-errors.js'
import { Ocb } from './webcrypto/ocb.js'

export interface Engine {
  update: (data: Uint8Array) => Uint8Array
  final: () => Uint8Array
  /** An authenticated mode's only: the rest have no associated data and no tag. */
  setAAD?: (aad: Uint8Array, plaintextLength: number | undefined) => void
  getAuthTag?: () => Uint8Array
  setAuthTag?: (tag: Uint8Array) => void
}

const EMPTY = new Uint8Array(0)

export const cannotAuthenticate = (): Error => new Error('Unsupported state or unable to authenticate data')
export const cannotUpdate = (): Error => new Error('Trying to add data in unsupported state')
const invalidLength = (): Error => codedError(RangeError, 'ERR_CRYPTO_INVALID_MESSAGELEN', 'Invalid message length')

function sameBytes (left: Uint8Array, right: Uint8Array): boolean {
  let difference = left.length ^ right.length
  for (let at = 0; at < left.length; at++) difference |= (left[at] as number) ^ (right[at] as number)
  return difference === 0
}

function join (pieces: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(pieces.reduce((length, piece) => length + piece.length, 0))
  let at = 0
  for (const piece of pieces) {
    out.set(piece, at)
    at += piece.length
  }
  return out
}

const word = (bytes: Uint8Array, at: number): number => new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0, true)

// ---------------------------------------------------------------------------------------------------- ChaCha20

const SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]
/** The one block `@noble/ciphers` will not give: its counter stops short of 2^32 - 1, where OpenSSL carries into the next word. */
function chachaBlock (key: Uint8Array, counter: number, nonce: Uint8Array): Uint8Array {
  const start = [...SIGMA, ...Array.from({ length: 8 }, (_, at) => word(key, at * 4)), counter, word(nonce, 0), word(nonce, 4), word(nonce, 8)]
  const x = Uint32Array.from(start)
  const rotate = (value: number, by: number): number => (value << by) | (value >>> (32 - by))
  const quarter = (a: number, b: number, c: number, d: number): void => {
    x[a] = x[a]! + x[b]!; x[d] = rotate(x[d]! ^ x[a]!, 16)
    x[c] = x[c]! + x[d]!; x[b] = rotate(x[b]! ^ x[c]!, 12)
    x[a] = x[a]! + x[b]!; x[d] = rotate(x[d]! ^ x[a]!, 8)
    x[c] = x[c]! + x[d]!; x[b] = rotate(x[b]! ^ x[c]!, 7)
  }
  for (let round = 0; round < 10; round++) {
    quarter(0, 4, 8, 12); quarter(1, 5, 9, 13); quarter(2, 6, 10, 14); quarter(3, 7, 11, 15)
    quarter(0, 5, 10, 15); quarter(1, 6, 11, 12); quarter(2, 7, 8, 13); quarter(3, 4, 9, 14)
  }
  const out = new Uint8Array(64)
  const view = new DataView(out.buffer)
  for (let at = 0; at < 16; at++) view.setUint32(at * 4, (x[at]! + start[at]!) >>> 0, true)
  return out
}

/** The keystream from block `counter` under `nonce`, fed in any pieces. A counter that passes 2^32 adds one to the first word of the nonce. */
function chachaStream (key: Uint8Array, nonce: Uint8Array, counter: number): (data: Uint8Array) => Uint8Array {
  const iv = nonce.slice()
  let block = counter
  let used = 64
  let keystream: Uint8Array = EMPTY
  const next = (): void => {
    block++
    if (block > 0xffffffff) {
      block = 0
      new DataView(iv.buffer).setUint32(0, (word(iv, 0) + 1) >>> 0, true)
    }
  }
  return (data) => {
    const out = new Uint8Array(data.length)
    let at = 0
    while (at < data.length) {
      if (used === 64) {
        // Whole blocks go through at once, as far as the counter lets them.
        const whole = Math.min(Math.floor((data.length - at) / 64), 0xffffffff - block)
        if (whole > 0) {
          out.set(chacha20(key, iv, data.subarray(at, at + whole * 64), undefined, block), at)
          at += whole * 64
          block += whole - 1
          next()
          continue
        }
        keystream = block === 0xffffffff ? chachaBlock(key, block, iv) : chacha20(key, iv, new Uint8Array(64), undefined, block)
        next()
        used = 0
      }
      const take = Math.min(64 - used, data.length - at)
      for (let index = 0; index < take; index++) out[at + index] = data[at + index]! ^ keystream[used + index]!
      used += take
      at += take
    }
    return out
  }
}

/** `chacha20`: the 16 bytes of the initialisation vector are the block counter, little-endian, and the nonce. */
export function chacha20Engine (key: Uint8Array, iv: Uint8Array): Engine {
  const stream = chachaStream(key, iv.slice(4), word(iv, 0))
  return { update: stream, final: () => EMPTY }
}

// ---------------------------------------------------------------------------------------------------- ChaCha20-Poly1305

export function chacha20Poly1305Engine (key: Uint8Array, nonce: Uint8Array, tagLength: number, decrypting: boolean): Engine {
  const mac = poly1305.create(chacha20(key, nonce, new Uint8Array(32)))
  const stream = chachaStream(key, nonce, 1)
  let aadLength = 0
  let length = 0
  let padded = false
  let tag: Uint8Array | undefined
  let expected: Uint8Array | undefined
  const pad = (size: number): void => { if (size % 16 !== 0) mac.update(new Uint8Array(16 - size % 16)) }
  // The associated data ends, and is padded to a block, where the message begins.
  const closeAad = (): void => {
    if (!padded) pad(aadLength)
    padded = true
  }
  return {
    update (data) {
      if (data.length > 0) closeAad()
      const out = stream(data)
      mac.update(decrypting ? data : out)
      length += data.length
      return out
    },
    setAAD (aad) {
      if (length > 0) throw codedError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Invalid state for operation setAAD')
      mac.update(aad)
      aadLength += aad.length
    },
    final () {
      closeAad()
      pad(length)
      const lengths = new Uint8Array(16)
      const view = new DataView(lengths.buffer)
      view.setBigUint64(0, BigInt(aadLength), true)
      view.setBigUint64(8, BigInt(length), true)
      mac.update(lengths)
      tag = mac.digest().slice(0, tagLength)
      if (decrypting && (expected === undefined || !sameBytes(tag, expected))) throw cannotAuthenticate()
      return EMPTY
    },
    getAuthTag: () => tag!,
    setAuthTag (given) { expected = given }
  }
}

// ---------------------------------------------------------------------------------------------------- AES-CCM

/** CCM (RFC 3610, SP 800-38C) of a whole message: the tag over the plaintext, and the counter mode that hides both. */
function ccm (key: Uint8Array, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array, tagLength: number, decrypting: boolean): { out: Uint8Array, tag: Uint8Array } {
  const q = 15 - nonce.length
  const counter = new Uint8Array(16)
  counter[0] = q - 1
  counter.set(nonce, 1)
  // The first block of keystream hides the tag; the message starts at the next.
  const stream = new Uint8Array(16 + data.length)
  stream.set(data, 16)
  const hidden = ctr(key, counter).encrypt(stream)
  const out = hidden.slice(16)
  const plaintext = decrypting ? out : data

  const header: number[] = []
  if (aad.length > 0) {
    if (aad.length < 0xff00) header.push(aad.length >> 8, aad.length & 0xff)
    else header.push(0xff, 0xfe, (aad.length >>> 24) & 0xff, (aad.length >>> 16) & 0xff, (aad.length >>> 8) & 0xff, aad.length & 0xff)
  }
  const associated = aad.length === 0 ? 0 : Math.ceil((header.length + aad.length) / 16) * 16
  const blocks = new Uint8Array(16 + associated + Math.ceil(plaintext.length / 16) * 16)
  blocks[0] = (aad.length > 0 ? 0x40 : 0) | (((tagLength - 2) / 2) << 3) | (q - 1)
  blocks.set(nonce, 1)
  for (let at = 15, rest = plaintext.length; at > 15 - q; at--, rest = Math.floor(rest / 256)) blocks[at] = rest & 0xff
  if (aad.length > 0) {
    blocks.set(header, 16)
    blocks.set(aad, 16 + header.length)
  }
  blocks.set(plaintext, 16 + associated)
  const chained = cbc(key, new Uint8Array(16), { disablePadding: true }).encrypt(blocks)
  const mac = chained.subarray(chained.length - 16)
  const tag = new Uint8Array(tagLength)
  for (let at = 0; at < tagLength; at++) tag[at] = mac[at]! ^ hidden[at]!
  return { out, tag }
}

/**
 * OpenSSL's CCM takes the message in one `update`, whose length may have been given with the associated data. On
 * decryption that call checks the tag and gives nothing when it is wrong, and `final` reports it.
 */
export function ccmEngine (key: Uint8Array, nonce: Uint8Array, tagLength: number, decrypting: boolean): Engine {
  // The length field takes what the nonce leaves of a block, and Node counts no further than 2^31 - 1.
  const most = Math.min(2 ** (8 * (15 - nonce.length)) - 1, 2 ** 31 - 1)
  let aad = EMPTY
  let declared: number | undefined
  let expected: Uint8Array | undefined
  let tag: Uint8Array | undefined
  let used = false
  let failed = false
  return {
    update (data) {
      if (used) {
        if (decrypting) return EMPTY
        throw cannotUpdate()
      }
      if (data.length > most) throw invalidLength()
      if (declared !== undefined && declared !== data.length) throw cannotUpdate()
      used = true
      if (decrypting && expected === undefined) {
        failed = true
        return EMPTY
      }
      const made = ccm(key, nonce, data, aad, tagLength, decrypting)
      if (decrypting) {
        failed = !sameBytes(made.tag, expected!)
        return failed ? EMPTY : made.out
      }
      tag = made.tag
      return made.out
    },
    setAAD (given, plaintextLength) {
      if (plaintextLength === undefined) throw codedError(TypeError, 'ERR_MISSING_ARGS', 'options.plaintextLength required for CCM mode with AAD')
      if (plaintextLength > most) throw invalidLength()
      declared = plaintextLength
      aad = given.slice()
    },
    final () {
      if (failed) throw cannotAuthenticate()
      if (!decrypting && tag === undefined) {
        throw Object.assign(new Error('error:1C800077:Provider routines::tag not set'), {
          library: 'Provider routines', reason: 'tag not set', code: 'ERR_OSSL_TAG_NOT_SET'
        })
      }
      return EMPTY
    },
    getAuthTag: () => tag!,
    setAuthTag (given) { expected = given }
  }
}

// ---------------------------------------------------------------------------------------------------- AES-OCB

export function ocbEngine (key: Uint8Array, nonce: Uint8Array, tagLength: number, decrypting: boolean): Engine {
  const message = new Ocb(key, nonce, tagLength, decrypting)
  let tag: Uint8Array | undefined
  let expected: Uint8Array | undefined
  return {
    update: (data) => message.update(data),
    setAAD (aad) { message.addAad(aad) },
    final () {
      const last = message.finish()
      tag = last.tag.slice(0, tagLength)
      // OpenSSL's OCB has no tag of length 0 to give or to take.
      if (tagLength === 0 || (decrypting && (expected === undefined || !sameBytes(tag, expected)))) throw cannotAuthenticate()
      return last.out
    },
    getAuthTag: () => tag!,
    setAuthTag (given) { expected = given }
  }
}

// ---------------------------------------------------------------------------------------------------- key wrap

/** RFC 3394's six rounds over `blocks`, halves of 8 bytes: the check value and the key in, both out. */
function wrapRounds (key: Uint8Array, check: Uint8Array, blocks: Uint8Array, unwrap: boolean): void {
  const schedule = unwrap ? unsafe.expandKeyDecLE(key) : unsafe.expandKeyLE(key)
  const count = blocks.length / 8
  const pair = new Uint8Array(16)
  for (let step = 0; step < 6 * count; step++) {
    const turn = unwrap ? 6 * count - step : step + 1
    const at = ((turn - 1) % count) * 8
    pair.set(check)
    pair.set(blocks.subarray(at, at + 8), 8)
    const mix = (): void => { for (let byte = 0; byte < 4; byte++) pair[7 - byte]! ^= (turn >>> (8 * byte)) & 0xff }
    if (unwrap) mix()
    if (unwrap) unsafe.decryptBlock(schedule, pair)
    else unsafe.encryptBlock(schedule, pair)
    if (!unwrap) mix()
    check.set(pair.subarray(0, 8))
    blocks.set(pair.subarray(8), at)
  }
}

function single (key: Uint8Array, block: Uint8Array, unwrap: boolean): Uint8Array {
  const made = block.slice()
  if (unwrap) unsafe.decryptBlock(unsafe.expandKeyDecLE(key), made)
  else unsafe.encryptBlock(unsafe.expandKeyLE(key), made)
  return made
}

/** RFC 3394 under the initial value `iv`; `undefined` where OpenSSL will not take the data, or the check fails. */
function wrap (key: Uint8Array, iv: Uint8Array, data: Uint8Array, unwrap: boolean): Uint8Array | undefined {
  if (data.length % 8 !== 0 || data.length < (unwrap ? 24 : 16)) return undefined
  const check = unwrap ? data.slice(0, 8) : iv.slice()
  const blocks = data.slice(unwrap ? 8 : 0)
  wrapRounds(key, check, blocks, unwrap)
  if (unwrap) return sameBytes(check, iv) ? blocks : undefined
  return join([check, blocks])
}

/** RFC 5649: the initial value holds `iv` and the length, and a key of one half-block is one AES block. */
function wrapPadded (key: Uint8Array, iv: Uint8Array, data: Uint8Array, unwrap: boolean): Uint8Array | undefined {
  if (!unwrap) {
    const check = new Uint8Array(8)
    check.set(iv)
    new DataView(check.buffer).setUint32(4, data.length)
    const blocks = new Uint8Array(Math.ceil(data.length / 8) * 8)
    blocks.set(data)
    if (blocks.length === 8) return single(key, join([check, blocks]), false)
    wrapRounds(key, check, blocks, false)
    return join([check, blocks])
  }
  if (data.length % 8 !== 0 || data.length < 16) return undefined
  let check: Uint8Array
  let blocks: Uint8Array
  if (data.length === 16) {
    const both = single(key, data, true)
    check = both.slice(0, 8)
    blocks = both.slice(8)
  } else {
    check = data.slice(0, 8)
    blocks = data.slice(8)
    wrapRounds(key, check, blocks, true)
  }
  const length = new DataView(check.buffer).getUint32(4)
  if (!sameBytes(check.subarray(0, 4), iv) || length > blocks.length || length <= blocks.length - 8) return undefined
  if (blocks.subarray(length).some((byte) => byte !== 0)) return undefined
  return blocks.slice(0, length)
}

/** Each `update` wraps or unwraps what it is given by itself, as OpenSSL's does; `final` gives nothing. */
export function wrapEngine (key: Uint8Array, iv: Uint8Array, padded: boolean, decrypting: boolean): Engine {
  return {
    update (data) {
      if (data.length === 0) return EMPTY
      const made = (padded ? wrapPadded : wrap)(key, iv.slice(), data, decrypting)
      if (made === undefined) throw cannotUpdate()
      return made
    },
    final: () => EMPTY
  }
}
