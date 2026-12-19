// The PEM text of a certificate, read as OpenSSL's `PEM_read_bio` reads it: the first block labelled as a certificate, its
// optional header (RFC 1421 `Proc-Type` and `DEK-Info`), and the failures each malformed shape raises. A block with an
// encryption header that names a cipher this reader knows is refused: decrypting it needs a passphrase no `X509Certificate`
// is given.

import { Buffer } from 'buffer'
import { refuseShim } from '../errors.js'
import { opensslFailure } from './crypto-x509-der.js'

/** A PEM read that failed with no error queued, so the error Node reports is the one of its second, DER attempt. */
export class SilentPemFailure extends Error {}

const LABELS = new Set(['CERTIFICATE', 'X509 CERTIFICATE', 'TRUSTED CERTIFICATE'])
/** `line` without the control characters and blanks at its end, found from the end in one pass (an expression for it takes time quadratic in a run of blanks that a character follows). */
function trimEnd (line: string): string {
  let end = line.length
  while (end > 0 && line.charCodeAt(end - 1) <= 0x20) end--
  return end === line.length ? line : line.slice(0, end)
}

/** The width OpenSSL requires of every line of a block that has a header, but the last. */
const LINE = 64

/** Ciphers a `DEK-Info` line may name, by family, with the length in bytes of the IV each takes. */
const CIPHERS: Array<[RegExp, number]> = [
  [/^(?:(?:AES|CAMELLIA|ARIA)-(?:128|192|256)|DES|DES-EDE3?|BF|CAST5|RC2|IDEA|SEED|SM4)-ECB$|^DES-EDE3?$|^RC4(?:-40)?$/, 0],
  [/^(?:AES|ARIA)-(?:128|192|256)-(?:GCM|CCM|OCB)$|^CHACHA20-POLY1305$/, 12],
  [/^(?:AES|CAMELLIA|ARIA)-(?:128|192|256)-(?:CBC|CFB1?|CFB8|OFB|CTR|XTS)$|^(?:AES|CAMELLIA)(?:128|192|256)$|^(?:SEED|SM4)-(?:CBC|CFB|OFB|CTR)$|^CHACHA20$/, 16],
  [/^(?:DES|DES-EDE3?|BF|CAST5|RC2|IDEA)-(?:CBC|CFB1?|CFB8|OFB)$|^(?:DES3|BF|CAST|CAST5|RC2)$/, 8]
]

const skip = (text: string, characters: string): string => text.replace(new RegExp(`^[${characters}]*`), '')

/** `PEM_get_EVP_CIPHER_INFO`: the failures a header can raise before any decryption. */
function checkHeader (header: string[]): void {
  let rest = `${header.join('\n')}\n`
  if (!rest.startsWith('Proc-Type:')) throw opensslFailure('not proc type')
  rest = skip(rest.slice(10), ' \\t')
  if (!rest.startsWith('4,')) throw new SilentPemFailure()
  rest = skip(rest.slice(2), ' \\t')
  if (!/^ENCRYPTED[ \t\r\n]/.test(rest)) throw opensslFailure('not encrypted')
  rest = skip(rest.slice(9), ' \\t\\r\\n')
  if (!rest.startsWith('DEK-Info:')) throw opensslFailure('not dek info')
  rest = skip(rest.slice(9), ' \\t')
  const comma = rest.indexOf(',')
  const name = (comma < 0 ? rest : rest.slice(0, comma)).toUpperCase()
  const cipher = CIPHERS.find(([pattern]) => pattern.test(name))
  if (cipher === undefined) throw opensslFailure('unsupported encryption')
  if (cipher[1] === 0) {
    if (comma >= 0) throw opensslFailure('unexpected dek iv')
  } else if (!new RegExp(`^[0-9A-Fa-f]{${cipher[1] * 2}}`).test(comma < 0 ? '' : rest.slice(comma + 1))) throw opensslFailure('bad iv chars')
}

/** The decoded body of the first PEM block labelled as a certificate, failing as `PEM_read_bio` does. */
export function pemBody (bytes: Uint8Array): Uint8Array {
  const text = Buffer.from(bytes).toString('latin1').replace(/^\xef\xbb\xbf/, '')
  const lines = text.split('\n')
  let at = 0
  for (;;) {
    let name: string | undefined
    while (at < lines.length && name === undefined) {
      const line = trimEnd(lines[at++]!)
      if (line.startsWith('-----BEGIN ') && line.endsWith('-----') && line.length >= 16) name = line.slice(11, -5)
    }
    if (name === undefined) throw opensslFailure('no start line')
    const before: string[] = []
    const header: string[] = []
    const data: string[] = []
    let seenBlank = false
    let end: string | undefined
    while (at < lines.length) {
      const line = trimEnd(lines[at++]!)
      if (line.startsWith('-----END ')) { end = line; break }
      if (line === '') {
        if (seenBlank) throw opensslFailure('bad end line')
        seenBlank = true
        header.push(...before.splice(0))
      } else if (!seenBlank) before.push(line)
      else {
        if (header.length > 0) {
          if (data.length > 0 && data[data.length - 1]!.length < LINE) throw opensslFailure('bad end line')
          if (line.length > LINE) throw new SilentPemFailure()
        }
        data.push(line)
      }
    }
    if (!seenBlank) {
      if (before.some((line) => line.includes(':'))) throw new SilentPemFailure()
      data.push(...before)
    }
    if (end !== `-----END ${name}-----`) throw opensslFailure('bad end line')
    if (header.length > 0) {
      if (data.length === 0) throw opensslFailure('bad end line')
      checkHeader(header)
      throw refuseShim('crypto.X509Certificate', 'unimplemented', 'crypto.X509Certificate: a PEM certificate encrypted with a passphrase, which this build does not decrypt.')
    }
    const base64 = data.join('').replace(/[\t\v\f\r ]/g, '')
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) throw opensslFailure('bad base64 decode')
    if (LABELS.has(name)) return new Uint8Array(Buffer.from(base64, 'base64'))
  }
}
