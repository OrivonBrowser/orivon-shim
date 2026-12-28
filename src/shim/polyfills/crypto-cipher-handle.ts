// What Node's native `CipherBase` (src/crypto/crypto_cipher.cc, MIT) does between the stream and OpenSSL, over the
// cipher engine (../crypto-engine): which names, key and nonce lengths are taken and in which order they are refused,
// how an authenticated mode's tag is set and read, what `update` and `final` fail with.

import { codedError } from '../node-errors.js'
import { CipherContext, cryptoEngine, MOST_COUNTED } from '../crypto-engine/engine.js'
import {
  cryptoError, invalidIv, invalidKeyLength, invalidMessageLength, invalidState, invalidTag, unknownCipher, unsupportedCipher
} from './crypto-cipher-errors.js'
import { cipherRow, type CipherRow } from './crypto-cipher-info.js'

const EMPTY = new Uint8Array(0)

/** `authTagLength` and `plaintextLength` left out, as Node's `getUIntOption` gives it. */
export const UNSET = -1

const CANNOT_UPDATE = 'Trying to add data in unsupported state'

/** The modes that need a piece in one call of the library: every other reads it the same from several. */
const WHOLE_MODES: ReadonlySet<CipherRow['mode']> = new Set(['ccm', 'wrap', 'xts'])

function refuseTooLong (data: Uint8Array): void {
  if (data.length > MOST_COUNTED) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'data is too long')
}

const validGcmTag = (length: number): boolean => length === 4 || length === 8 || (length >= 12 && length <= 16)

/**
 * OpenSSL's AES-CBC-HMAC ciphers, which it has on x86 alone: without the TLS record calls, which Node has not, they are
 * AES-CBC with no padding that takes whole blocks only. The HMAC they feed is read by nothing.
 */
const stitched = (name: string): string | undefined => /^(aes-\d+-cbc)-hmac-sha\d+$/.exec(name)?.[1]

export class CipherHandle {
  private context: CipherContext | undefined
  private readonly row: CipherRow
  private readonly blocksOnly: boolean
  private readonly authenticated: boolean
  private readonly chachaPoly: boolean
  private tagLength = UNSET
  private tag: Uint8Array | undefined
  private tagSet = false
  private authFailed = false
  private mostCcm = 0x7fffffff

  /** `asked` is the name as the program wrote it; `key` and `iv` are read, not kept. */
  constructor (private readonly encrypt: boolean, asked: string, key: Uint8Array, iv: Uint8Array | null, authTagLength: number) {
    const row = cipherRow(asked)
    if (row === undefined) throw unknownCipher()
    this.row = row
    this.chachaPoly = row.name === 'chacha20-poly1305'
    this.authenticated = this.chachaPoly || row.mode === 'gcm' || row.mode === 'ccm' || row.mode === 'ocb'
    const plain = stitched(row.name)
    this.blocksOnly = plain !== undefined

    const vector = iv ?? EMPTY
    if (vector.length === 0 && row.ivLength !== 0) throw invalidIv()
    if (!this.authenticated && vector.length !== 0 && vector.length !== row.ivLength) throw invalidIv()
    if (this.chachaPoly && vector.length > 12) throw invalidIv()
    if (row.legacy) throw unsupportedCipher()

    const engine = cryptoEngine()
    const context = CipherContext.create(engine, plain ?? row.name, encrypt, row.mode === 'wrap')
    if (context === undefined) throw cryptoError(engine.takeErrors(), 'Failed to initialize cipher')
    this.context = context
    try {
      if (this.blocksOnly) context.setPadding(false)
      if (this.authenticated) this.initAuthenticated(context, asked, vector.length, authTagLength)
      if (!context.setKeyLength(key.length)) throw invalidKeyLength()
      if (!context.init(key, vector)) throw cryptoError(engine.takeErrors(), 'Failed to initialize cipher')
    } catch (error) {
      this.release()
      throw error
    } finally {
      engine.takeErrors()
    }
  }

  private initAuthenticated (context: CipherContext, asked: string, ivLength: number, given: number): void {
    if (!context.setIvLength(ivLength)) throw invalidIv()
    const { mode } = this.row
    if (mode === 'gcm') {
      if (given !== UNSET) {
        if (!validGcmTag(given)) throw invalidTag(`Invalid authentication tag length: ${String(given)}`)
        this.tagLength = given
      }
      return
    }
    let length = given
    if (length === UNSET) {
      if (!this.chachaPoly) throw invalidTag(`authTagLength required for ${asked}`)
      length = 16
    }
    if (!context.setTagLength(length)) throw invalidTag(`Invalid authentication tag length: ${String(length)}`)
    this.tagLength = length
    // What the nonce leaves of a block counts the message, and Node counts no further than 2^31 - 1.
    if (mode === 'ccm') this.mostCcm = Math.min(2 ** (8 * (15 - ivLength)) - 1, 2 ** 31 - 1)
  }

  private release (): void {
    this.context?.free()
    this.context = undefined
  }

  /** `update`'s failure: Node has popped what OpenSSL queued before it words this one. */
  private refusedUpdate (): Error {
    cryptoEngine().takeErrors()
    return new Error(CANNOT_UPDATE)
  }

  private failure (fallback: string): Error {
    return cryptoError(cryptoEngine().takeErrors(), fallback)
  }

  update (data: Uint8Array): Uint8Array {
    const { context } = this
    if (context === undefined) throw new Error(CANNOT_UPDATE)
    refuseTooLong(data)
    const ccm = this.row.mode === 'ccm'
    if (ccm && data.length > this.mostCcm) throw invalidMessageLength()
    if (this.blocksOnly && data.length % 16 !== 0) throw new Error(CANNOT_UPDATE)
    // Key wrap asks for the length of its output before it writes it, and fails there when the input is wrong.
    if (this.encrypt && this.row.mode === 'wrap' && context.update(data, false).result !== 1) throw this.refusedUpdate()
    const { result, bytes } = context.update(data, true, !WHOLE_MODES.has(this.row.mode))
    if (result !== 1) {
      // Counter-with-CBC-MAC checks its tag in this call, and reports it in `final`.
      if (!this.encrypt && ccm) {
        this.authFailed = true
        cryptoEngine().takeErrors()
        return EMPTY
      }
      throw this.refusedUpdate()
    }
    return bytes
  }

  final (): Uint8Array {
    const { context } = this
    if (context === undefined) throw invalidState()
    let ok: boolean
    let bytes: Uint8Array = EMPTY
    if (!this.encrypt && this.row.mode === 'ccm') {
      ok = !this.authFailed
    } else {
      const made = context.final()
      ok = made.ok
      bytes = made.bytes
      if (ok && this.encrypt && this.authenticated) {
        if (this.tagLength === UNSET) this.tagLength = 16
        this.tag = context.getTag(this.tagLength)
        ok = this.tag !== undefined
      }
    }
    const error = ok ? undefined : this.failure(this.authenticated ? 'Unsupported state or unable to authenticate data' : 'Unsupported state')
    this.release()
    cryptoEngine().takeErrors()
    if (error !== undefined) throw error
    return bytes
  }

  setAutoPadding (padding: boolean): boolean {
    if (this.context === undefined) return false
    if (!this.blocksOnly) this.context.setPadding(padding)
    return true
  }

  /** The tag an encryption made, once `final` has run. */
  getAuthTag (): Uint8Array | undefined {
    return this.encrypt && this.context === undefined ? this.tag : undefined
  }

  setAuthTag (tag: Uint8Array): boolean {
    const { context } = this
    if (context === undefined || !this.authenticated || this.encrypt || this.tagSet) return false
    const fits = this.row.mode === 'gcm'
      ? (this.tagLength === UNSET || this.tagLength === tag.length) && validGcmTag(tag.length)
      : this.tagLength === tag.length
    if (!fits) throw invalidTag(`Invalid authentication tag length: ${String(tag.length)}`)
    if (this.row.mode === 'gcm' && this.tagLength === UNSET && tag.length !== 16) warnShortTag()
    this.tagLength = tag.length
    if (!context.setTag(tag)) {
      cryptoEngine().takeErrors()
      return false
    }
    this.tagSet = true
    return true
  }

  setAAD (aad: Uint8Array, plaintextLength: number): boolean {
    const { context } = this
    if (context === undefined || !this.authenticated) return false
    refuseTooLong(aad)
    try {
      if (this.row.mode === 'ccm') {
        if (plaintextLength < 0) throw codedError(TypeError, 'ERR_MISSING_ARGS', 'options.plaintextLength required for CCM mode with AAD')
        if (plaintextLength > this.mostCcm) throw invalidMessageLength()
        if (context.update(plaintextLength, false).result !== 1) return false
      }
      return context.update(aad, false).result === 1
    } finally {
      cryptoEngine().takeErrors()
    }
  }
}

let warned = false

function warnShortTag (): void {
  if (warned) return
  warned = true
  const host = (globalThis as { process?: { noDeprecation?: boolean, emitWarning?: (warning: string, type: string, code: string) => void } }).process
  if (host?.noDeprecation !== true) {
    host?.emitWarning?.('Using AES-GCM authentication tags of less than 128 bits without specifying the authTagLength option when initializing decryption is deprecated.', 'DeprecationWarning', 'DEP0182')
  }
}
