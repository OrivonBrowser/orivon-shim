// An MHTML file as Chromium writes one (`savePage(path, 'MHTML')`): a `multipart/related` message whose first part is
// the page, text in quoted-printable and everything else in base64, lines ended with CR LF.

export interface MhtmlPart {
  /** The `Content-ID` a frame names the part by, without its angle brackets. */
  readonly id?: string
  readonly location: string
  readonly type: string
  readonly bytes: Uint8Array
}

export interface Mhtml {
  readonly url: string
  readonly title: string
  readonly date: Date
  /** The page first. */
  readonly parts: readonly MhtmlPart[]
}

const LINE = 76
const HEX = '0123456789ABCDEF'
const escaped = (byte: number): string => `=${HEX[byte >> 4] ?? ''}${HEX[byte & 15] ?? ''}`

export function quotedPrintable (bytes: Uint8Array): string {
  const out: string[] = []
  let line = ''
  const put = (unit: string): void => {
    if (line.length + unit.length > LINE - 1) { out.push(`${line}=\r\n`); line = '' }
    line += unit
  }
  for (let at = 0; at < bytes.length; at++) {
    const byte = bytes[at] ?? 0
    if (byte === 0x0a || (byte === 0x0d && bytes[at + 1] === 0x0a)) {
      if (byte === 0x0d) at++
      out.push(`${line}\r\n`)
      line = ''
    } else if (byte === 0x09 || byte === 0x20) {
      const next = bytes[at + 1]
      // A space that ends its line would be taken for padding.
      put(next === undefined || next === 0x0a || next === 0x0d ? escaped(byte) : String.fromCharCode(byte))
    } else put(byte >= 0x21 && byte <= 0x7e && byte !== 0x3d ? String.fromCharCode(byte) : escaped(byte))
  }
  out.push(line)
  return out.join('')
}

export function base64Lines (bytes: Uint8Array): string {
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return (btoa(binary).match(/.{1,76}/g) ?? []).join('\r\n')
}

/** A header's value: as it is when plain ASCII, else an encoded word. */
export function headerValue (text: string): string {
  const flat = text.replace(/[\r\n]+/g, ' ')
  if (/^[\x20-\x7e]*$/.test(flat)) return flat
  const bytes = new TextEncoder().encode(flat)
  let word = ''
  for (const byte of bytes) word += byte > 0x20 && byte < 0x7f && byte !== 0x3d && byte !== 0x3f && byte !== 0x5f ? String.fromCharCode(byte) : escaped(byte)
  return `=?utf-8?Q?${word}?=`
}

const textual = (type: string): boolean => type === 'text/html' || type === 'text/css'

export function writeMhtml (file: Mhtml): string {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => (byte % 36).toString(36)).join('')
  const boundary = `----MultipartBoundary--${random}----`
  const head = [
    'From: <Saved by Blink>',
    `Snapshot-Content-Location: ${headerValue(file.url)}`,
    `Subject: ${headerValue(file.title)}`,
    `Date: ${file.date.toUTCString().replace('GMT', '-0000')}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/related;',
    '\ttype="text/html";',
    `\tboundary="${boundary}"`
  ].join('\r\n')
  const parts = file.parts.map((part) => [
    `--${boundary}`,
    `Content-Type: ${part.type}`,
    ...(part.id === undefined ? [] : [`Content-ID: <${part.id}>`]),
    `Content-Transfer-Encoding: ${textual(part.type) ? 'quoted-printable' : 'base64'}`,
    ...(part.location.startsWith('cid:') ? [] : [`Content-Location: ${headerValue(part.location)}`]),
    '',
    textual(part.type) ? quotedPrintable(part.bytes) : base64Lines(part.bytes)
  ].join('\r\n'))
  return `${head}\r\n\r\n\r\n${parts.join('\r\n')}\r\n--${boundary}--\r\n`
}
