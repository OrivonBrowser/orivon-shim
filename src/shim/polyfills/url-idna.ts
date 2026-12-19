// Internationalised domain names for `url`: Node's `domainToASCII` and `domainToUnicode`, and the `toASCII` the legacy
// `url.parse` runs on a host. The mapping and validity tables of IDNA (UTS 46) are the platform's: the host parser a
// `URL` runs on a special scheme applies them, as Node's C++ applies ada's on the same call. What this file adds is the
// RFC 3492 decoder behind `domainToUnicode`, and the care that keeps the host parser to the one job asked of it.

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
 * ada's `to_ascii` as `url.parse` calls it, for a host the parse loop has already cut at the characters that end one: ''
 * for what it refuses. A host with no non-ASCII letter and no `xn--` label is its lower-case self; an `xn--` label is
 * checked by the host parser, and any other host goes through it whole (the mapping can join or split labels). The parser
 * also reads numbers as an IPv4 address, so a probe label that is no number follows the host.
 */
export function toASCII (domain: string): string {
  if (!NON_ASCII.test(domain)) {
    const lower = domain.toLowerCase()
    if (!lower.includes('xn--')) return lower
    for (const label of lower.split('.')) {
      if (!label.startsWith('xn--')) continue
      const { stood } = standIn(label)
      if (HOST_DELIMITERS.test(stood) || parsedHostname(`${stood}.a`) !== `${stood}.a`) return ''
    }
    return lower
  }
  const { stood, restore } = standIn(domain)
  if (HOST_DELIMITERS.test(stood)) return ''
  const probed = parsedHostname(`${stood}.a`)
  return probed === null ? '' : restore(probed.slice(0, -2))
}

/** ada's `to_unicode`: each `xn--` label of an ASCII hostname decoded, and a label that does not decode kept as it is. */
export function toUnicode (domain: string): string {
  return domain.split('.').map((label) => {
    if (!label.startsWith('xn--')) return label
    return decodePunycode(label.slice(4)) ?? label
  }).join('.')
}

function missingDomain (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_MISSING_ARGS', 'The "domain" argument must be specified')
}

/** `url.domainToASCII(domain)`: the host the platform's parser makes of it, '' for a domain it refuses. */
export function domainToASCII (domain?: unknown): string {
  if (arguments.length < 1) throw missingDomain()
  const text = `${domain as string}`
  if (text === '') return ''
  return parsedHostname(text) ?? ''
}

/** `url.domainToUnicode(domain)`: that host with each `xn--` label shown as the Unicode it stands for. */
export function domainToUnicode (domain?: unknown): string {
  if (arguments.length < 1) throw missingDomain()
  const text = `${domain as string}`
  if (text === '') return ''
  const host = parsedHostname(text)
  return host === null ? '' : toUnicode(host)
}
