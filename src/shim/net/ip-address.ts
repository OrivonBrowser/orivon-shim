// IP address text, bytes and order as Node's `SocketAddress` and `BlockList` see them. The text is read the way libuv
// reads it (`uv_ip4_addr`, `uv_ip6_addr`) and written the way libuv writes it (`uv_inet_ntop`), and the comparisons are
// those of Node's `node_sockaddr.cc`, rule for rule: a rule that looks odd (a prefix that ignores the bytes after it,
// `::1:2` printed as `::0.1.0.2`) is what Node answers, measured. Pure computation: no capability, no clock.

export type Family = 'ipv4' | 'ipv6'

/** An address: four bytes for `ipv4`, sixteen for `ipv6`, most significant first. */
export interface Address {
  readonly family: Family
  readonly bytes: Uint8Array
}

/** What a comparison says of two addresses; `undefined` when they cannot be ordered (an IPv6 one that is not IPv4-mapped, against an IPv4 one). */
export type Order = -1 | 0 | 1 | undefined

const MAPPED_PREFIX = 12

function hexValue (code: number): number {
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 97 && code <= 102) return code - 87
  if (code >= 65 && code <= 70) return code - 55
  return -1
}

/** libuv's `inet_pton4` over `text[start, end)`: four decimal parts, no leading zero, no part above 255. */
function parseV4Range (text: string, start: number, end: number): Uint8Array | undefined {
  const bytes = new Uint8Array(4)
  let sawDigit = false
  let octets = 0
  let at = 0
  for (let index = start; index < end; index++) {
    const code = text.charCodeAt(index)
    if (code >= 48 && code <= 57) {
      const next = bytes[at]! * 10 + (code - 48)
      if (sawDigit && bytes[at] === 0) return undefined
      if (next > 255) return undefined
      bytes[at] = next
      if (!sawDigit) {
        if (++octets > 4) return undefined
        sawDigit = true
      }
    } else if (code === 46 && sawDigit) {
      if (octets === 4) return undefined
      at++
      sawDigit = false
    } else {
      return undefined
    }
  }
  return octets < 4 ? undefined : bytes
}

/** libuv's `inet_pton6` over the whole of `text` (no zone): groups of up to four hex digits, one `::`, an IPv4 tail. */
function parseV6Text (text: string): Uint8Array | undefined {
  const end = text.length
  const out = new Uint8Array(16)
  let tp = 0
  let colonp = -1
  let src = 0
  if (end === 0) return undefined
  if (text.charCodeAt(0) === 58) {
    if (++src === end) return undefined
    if (text.charCodeAt(src) !== 58) return undefined
  }
  let curtok = src
  let seenDigits = 0
  let value = 0
  while (src < end) {
    const code = text.charCodeAt(src++)
    const digit = hexValue(code)
    if (digit >= 0) {
      value = (value << 4) | digit
      if (++seenDigits > 4) return undefined
      continue
    }
    if (code === 58) {
      curtok = src
      if (seenDigits === 0) {
        if (colonp !== -1) return undefined
        colonp = tp
        continue
      } else if (src === end) {
        return undefined
      }
      if (tp + 2 > 16) return undefined
      out[tp++] = (value >> 8) & 0xff
      out[tp++] = value & 0xff
      seenDigits = 0
      value = 0
      continue
    }
    if (code === 46 && tp + 4 <= 16) {
      const tail = parseV4Range(text, curtok, end)
      if (tail !== undefined) {
        out.set(tail, tp)
        tp += 4
        seenDigits = 0
        break
      }
    }
    return undefined
  }
  if (seenDigits > 0) {
    if (tp + 2 > 16) return undefined
    out[tp++] = (value >> 8) & 0xff
    out[tp++] = value & 0xff
  }
  if (colonp !== -1) {
    // `::` would expand to a zero-width field.
    if (tp === 16) return undefined
    const moved = tp - colonp
    out.copyWithin(16 - moved, colonp, tp)
    out.fill(0, colonp, 16 - moved)
    tp = 16
  }
  return tp === 16 ? out : undefined
}

/** The address `uv_ip4_addr` makes of `text`, or undefined. */
export function parseIPv4 (text: string): Address | undefined {
  const bytes = parseV4Range(text, 0, text.length)
  return bytes === undefined ? undefined : { family: 'ipv4', bytes }
}

/** The address `uv_ip6_addr` makes of `text`, or undefined: a `%zone` is cut off (past 39 characters it cuts the address itself). */
export function parseIPv6 (text: string): Address | undefined {
  const zone = text.indexOf('%')
  const bytes = parseV6Text(zone === -1 ? text : text.slice(0, Math.min(zone, 39)))
  return bytes === undefined ? undefined : { family: 'ipv6', bytes }
}

/** `a.b.c.d`. */
function formatV4 (bytes: Uint8Array, start = 0): string {
  return `${String(bytes[start])}.${String(bytes[start + 1])}.${String(bytes[start + 2])}.${String(bytes[start + 3])}`
}

/** libuv's `inet_ntop6`: the longest run of zero groups (a first one if tied, none under two) becomes `::`, and an IPv4-compatible or IPv4-mapped address ends in dotted form. */
function formatV6 (bytes: Uint8Array): string {
  const words: number[] = []
  for (let index = 0; index < 8; index++) words.push((bytes[index * 2]! << 8) | bytes[index * 2 + 1]!)
  let best = { base: -1, len: 0 }
  let current = { base: -1, len: 0 }
  for (let index = 0; index < 8; index++) {
    if (words[index] === 0) {
      if (current.base === -1) current = { base: index, len: 1 }
      else current.len++
    } else if (current.base !== -1) {
      if (best.base === -1 || current.len > best.len) best = current
      current = { base: -1, len: 0 }
    }
  }
  if (current.base !== -1 && (best.base === -1 || current.len > best.len)) best = current
  if (best.base !== -1 && best.len < 2) best = { base: -1, len: 0 }

  let text = ''
  for (let index = 0; index < 8; index++) {
    if (best.base !== -1 && index >= best.base && index < best.base + best.len) {
      if (index === best.base) text += ':'
      continue
    }
    if (index !== 0) text += ':'
    if (index === 6 && best.base === 0 && (best.len === 6 || (best.len === 5 && words[5] === 0xffff))) {
      text += formatV4(bytes, 12)
      break
    }
    text += words[index]!.toString(16)
  }
  if (best.base !== -1 && best.base + best.len === 8) text += ':'
  return text
}

/** The text of an address, as `SocketAddress#address` and the rules of a `BlockList` write it. */
export function formatAddress (address: Address): string {
  return address.family === 'ipv4' ? formatV4(address.bytes) : formatV6(address.bytes)
}

/** Whether the first twelve bytes of an IPv6 address are the IPv4-mapped prefix `::ffff:0:0/96`. */
function isMapped (bytes: Uint8Array): boolean {
  for (let index = 0; index < MAPPED_PREFIX; index++) {
    if (bytes[index] !== (index >= 10 ? 0xff : 0)) return false
  }
  return true
}

function compareBytes (one: Uint8Array, oneStart: number, two: Uint8Array, twoStart: number, length: number): -1 | 0 | 1 {
  for (let index = 0; index < length; index++) {
    const difference = one[oneStart + index]! - two[twoStart + index]!
    if (difference !== 0) return difference < 0 ? -1 : 1
  }
  return 0
}

/** `compare_ipv4_ipv6`: where the IPv4 address stands against an IPv6 one, which must be IPv4-mapped to be ordered. */
function compareV4V6 (v4: Uint8Array, v6: Uint8Array): Order {
  if (!isMapped(v6)) return undefined
  return compareBytes(v4, 0, v6, MAPPED_PREFIX, 4)
}

/** Where `one` stands against `two`: -1 before, 0 equal, 1 after, undefined when they cannot be ordered. */
export function compareAddresses (one: Address, two: Address): Order {
  if (one.family === 'ipv4') {
    return two.family === 'ipv4' ? compareBytes(one.bytes, 0, two.bytes, 0, 4) : compareV4V6(one.bytes, two.bytes)
  }
  if (two.family === 'ipv6') return compareBytes(one.bytes, 0, two.bytes, 0, 16)
  const order = compareV4V6(two.bytes, one.bytes)
  return order === undefined ? undefined : (-order as -1 | 0 | 1)
}

/** `is_match`: the same address, an IPv4 one equal to an IPv4-mapped IPv6 one included. Ports and flow labels play no part. */
export function addressesMatch (one: Address, two: Address): boolean {
  if (one.family === 'ipv4' && two.family === 'ipv4') return compareBytes(one.bytes, 0, two.bytes, 0, 4) === 0
  if (one.family === 'ipv6' && two.family === 'ipv6') return compareBytes(one.bytes, 0, two.bytes, 0, 16) === 0
  const [v4, v6] = one.family === 'ipv4' ? [one, two] : [two, one]
  return compareV4V6(v4.bytes, v6.bytes) === 0
}

function numberOf (bytes: Uint8Array, start: number): number {
  return ((bytes[start]! << 24) | (bytes[start + 1]! << 16) | (bytes[start + 2]! << 8) | bytes[start + 3]!) >>> 0
}

/** The 32-bit mask of a prefix length, `((1 << prefix) - 1) << (32 - prefix)` as Node computes it: all zero for 0. */
function maskOf (prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
}

/** The byte mask of the partial byte after the whole ones of an IPv6 prefix. */
function partialMask (remainder: number): number {
  return (((1 << remainder) - 1) << (8 - remainder)) & 0xff
}

/**
 * `is_in_network`: whether `address` is inside `network`/`prefix`. Where the families differ the IPv4 side is read as
 * its IPv4-mapped IPv6 form, and an IPv6 address that is not mapped is outside every IPv4 network. A prefix that
 * ends on a whole byte ignores the byte after it, so `::ffff:1.2.3.0/8` holds every address Node says it holds.
 */
export function isInNetwork (address: Address, network: Address, prefix: number): boolean {
  if (address.family === 'ipv4' && network.family === 'ipv4') {
    const mask = maskOf(prefix)
    return ((numberOf(address.bytes, 0) & mask) >>> 0) === ((numberOf(network.bytes, 0) & mask) >>> 0)
  }
  if (address.family === 'ipv6' && network.family === 'ipv6') {
    if (prefix === 128) return compareBytes(address.bytes, 0, network.bytes, 0, 16) === 0
    const remainder = prefix % 8
    const length = (prefix - remainder) / 8
    if (compareBytes(address.bytes, 0, network.bytes, 0, length) !== 0) return false
    const mask = partialMask(remainder)
    return (address.bytes[length]! & mask) === (network.bytes[length]! & mask)
  }
  if (address.family === 'ipv4') {
    // An IPv4 address against an IPv6 network: its mapped form, byte by byte.
    if (prefix === 128) return compareV4V6(address.bytes, network.bytes) === 0
    const remainder = prefix % 8
    const length = (prefix - remainder) / 8
    const mapped = new Uint8Array(16)
    mapped.fill(0xff, 10, 12)
    mapped.set(address.bytes, 12)
    if (compareBytes(mapped, 0, network.bytes, 0, length) !== 0) return false
    const mask = partialMask(remainder)
    return (mapped[length]! & mask) === (network.bytes[length]! & mask)
  }
  // An IPv6 address against an IPv4 network.
  if (prefix === 32) return compareV4V6(network.bytes, address.bytes) === 0
  if (!isMapped(address.bytes)) return false
  const mask = maskOf(prefix)
  return ((numberOf(address.bytes, MAPPED_PREFIX) & mask) >>> 0) === ((numberOf(network.bytes, 0) & mask) >>> 0)
}
