// Internationalised domain names for `url`: Node's `domainToASCII` and `domainToUnicode`, and the `toASCII` the legacy
// `url.parse` runs on a host. The mapping and validity tables of IDNA (UTS 46) are the platform's: the host parser a
// `URL` runs on a special scheme applies them, as Node's C++ applies ada's on the same call. What this file adds is the
// RFC 3492 decoder behind `domainToUnicode`, the check of every ASCII `xn--` label (an engine's host parser may take one as
// it stands), and the care that keeps the host parser to the one job asked of it.

import { codedError } from '../node-errors.js'

const BASE = 36
const T_MIN = 1
const T_MAX = 26
const SKEW = 38
const DAMP = 700
const INITIAL_BIAS = 72
const INITIAL_N = 128
const MAX_INT = 0x7fffffff

const NON_ASCII = /[^\x00-\x7f]/
/** What the host parser refuses or reads as a delimiter, so a host that holds one never reaches it. */
const HOST_DELIMITERS = /[\x00\t\n\r #%/:<>?@[\\\]^|]/
/** The other control characters: IDNA lets one stand in a label, where the host parser refuses a host that holds one. */
const CONTROLS = /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/g
/** Characters IDNA lets stand in a label as a control does, each taking a control's place while the host parser works. */
const STAND_INS = ['_', '!', '$', '&', '(', ')', '*', '+', ',', '=', '~']

function adapt (delta: number, points: number, first: boolean): number {
  delta = first ? Math.floor(delta / DAMP) : delta >> 1
  delta += Math.floor(delta / points)
  let k = 0
  while (delta > ((BASE - T_MIN) * T_MAX) >> 1) {
    delta = Math.floor(delta / (BASE - T_MIN))
    k += BASE
  }
  return k + Math.floor(((BASE - T_MIN + 1) * delta) / (delta + SKEW))
}

/** The value of a punycode digit: `a` to `z` are 0 to 25 and `0` to `9` are 26 to 35, in either case. */
function digitValue (code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 26
  if (code >= 0x61 && code <= 0x7a) return code - 0x61
  if (code >= 0x41 && code <= 0x5a) return code - 0x41
  return -1
}

/** RFC 3492 section 6.2: the Unicode text a punycode label (without its `xn--`) stands for, or null when it is not valid punycode. */
function decodePunycode (input: string): string | null {
  const output: number[] = []
  let n = INITIAL_N
  let i = 0
  let bias = INITIAL_BIAS
  let at = 0
  const delimiter = input.lastIndexOf('-')
  if (delimiter !== -1) {
    for (; at < delimiter; at++) {
      const code = input.charCodeAt(at)
      if (code >= 0x80) return null
      output.push(code)
    }
    at = delimiter + 1
  }
  while (at < input.length) {
    const previous = i
    let weight = 1
    for (let k = BASE; ; k += BASE) {
      if (at >= input.length) return null
      const digit = digitValue(input.charCodeAt(at++))
      if (digit < 0) return null
      if (digit > Math.floor((MAX_INT - i) / weight)) return null
      i += digit * weight
      const threshold = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias
      if (digit < threshold) break
      if (weight > Math.floor(MAX_INT / (BASE - threshold))) return null
      weight *= BASE - threshold
    }
    const count = output.length + 1
    bias = adapt(i - previous, count, previous === 0)
    if (Math.floor(i / count) > MAX_INT - n) return null
    n += Math.floor(i / count)
    i %= count
    if (n > 0x10ffff) return null
    output.splice(i, 0, n)
    i++
  }
  let text = ''
  for (const point of output) text += String.fromCodePoint(point)
  return text
}

/**
 * The hostname the platform's host parser makes of `domain` on a special scheme, or null when it refuses. This is the call
 * Node's C++ makes (`set_hostname` on `ws://x`), and a refusal leaves the URL as it was: a second URL with another initial
 * host tells a refusal from a domain that is itself `x`.
 */
function parsedHostname (domain: string): string | null {
  const first = new URL('ws://x')
  first.hostname = domain
  if (first.hostname !== 'x') return first.hostname
  const second = new URL('ws://y')
  second.hostname = domain
  return second.hostname === 'y' ? null : second.hostname
}

/** `text` with each control character replaced by one that is not in it, and what turns the answer back. */
function standIn (text: string): { stood: string, restore: (answer: string) => string } {
  const controls = text.match(CONTROLS)
  const stand = controls === null ? undefined : STAND_INS.find((candidate) => !text.includes(candidate))
  if (controls === null || stand === undefined) return { stood: text, restore: (answer) => answer }
  return {
    stood: text.replace(CONTROLS, stand),
    restore: (answer) => {
      let at = 0
      return answer.replaceAll(stand, () => controls[at++] ?? stand)
    }
  }
}

/**
 * The Unicode text an ASCII `xn--` label stands for, or null when IDNA does not allow the label: it does not decode, it
 * decodes to ASCII only (whatwg/url#760), or the host parser does not turn the text back into this very label (the mapping
 * or normalisation would change it, or it is not a valid label). ada checks each such label itself; an engine whose host
 * parser takes any ASCII `xn--` label as it stands needs this check, or a label that decodes to a dot, an override or a
 * zero-width space shows a host other than the one the URL points to.
 */
function decodedXnLabel (label: string): string | null {
  const lower = label.toLowerCase()
  const decoded = decodePunycode(lower.slice(4))
  if (decoded === null || !NON_ASCII.test(decoded)) return null
  const { stood, restore } = standIn(decoded)
  if (HOST_DELIMITERS.test(stood)) return null
  const probed = parsedHostname(`${stood}.a`)
  return probed !== null && restore(probed) === `${lower}.a` ? decoded : null
}

/** Whether every `xn--` label of an ASCII host is one IDNA allows. */
function xnLabelsAllowed (host: string): boolean {
  return host.split('.').every((label) => !label.startsWith('xn--') || decodedXnLabel(label) !== null)
}

/**
 * ada's `to_ascii` as `url.parse` calls it, for a host the parse loop has already cut at the characters that end one: ''
 * for what it refuses. A host with no non-ASCII letter and no `xn--` label is its lower-case self; each `xn--` label is
 * checked here, and any other host goes through the host parser whole (the mapping can join or split labels). The parser
 * also reads numbers as an IPv4 address, so a probe label that is no number follows the host.
 */
export function toASCII (domain: string): string {
  if (!NON_ASCII.test(domain)) {
    const lower = domain.toLowerCase()
    return lower.includes('xn--') && !xnLabelsAllowed(lower) ? '' : lower
  }
  const { stood, restore } = standIn(domain)
  if (HOST_DELIMITERS.test(stood)) return ''
  const probed = parsedHostname(`${stood}.a`)
  if (probed === null) return ''
  const ascii = restore(probed.slice(0, -2))
  return xnLabelsAllowed(ascii) ? ascii : ''
}

/** ada's `to_unicode`: each `xn--` label of an ASCII hostname decoded, and a label IDNA does not allow kept as it is. */
export function toUnicode (domain: string): string {
  return domain.split('.').map((label) => {
    if (!label.startsWith('xn--')) return label
    return decodedXnLabel(label) ?? label
  }).join('.')
}

function missingDomain (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_MISSING_ARGS', 'The "domain" argument must be specified')
}

/** `url.domainToASCII(domain)`: the host the platform's parser makes of it, '' for a domain it refuses or whose `xn--` label IDNA does not allow. */
export function domainToASCII (domain?: unknown): string {
  if (arguments.length < 1) throw missingDomain()
  const text = `${domain as string}`
  if (text === '') return ''
  const host = parsedHostname(text)
  return host !== null && xnLabelsAllowed(host) ? host : ''
}

/** `url.domainToUnicode(domain)`: that host with each `xn--` label shown as the Unicode it stands for. */
export function domainToUnicode (domain?: unknown): string {
  if (arguments.length < 1) throw missingDomain()
  const text = `${domain as string}`
  if (text === '') return ''
  const host = parsedHostname(text)
  return host !== null && xnLabelsAllowed(host) ? toUnicode(host) : ''
}
